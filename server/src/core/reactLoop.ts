import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { config } from "../config.js";
import type { AgentCard, AgentTool } from "../types/agent.js";
import type { SSEEmitter } from "../types/sse.js";
import { approvalStore } from "./approvalStore.js";
import { callWithTools } from "./llm.js";

export interface ReActLoopOptions {
  agentName: AgentCard["name"];
  systemPrompt: string;
  userQuery: string;
  tools: AgentTool<any>[];
  userId: string;
  sessionId: string;
  stepId?: string;
  emit: SSEEmitter;
  signal: AbortSignal;
  maxSteps?: number;
}

export interface ReActLoopResult {
  output: string;
  pendingApproval?: {
    approvalId: string;
    tool: string;
    args: Record<string, unknown>;
    summary: string;
  };
}

/**
 * 原生手写 ReAct 工具调用循环：
 * 1. 每轮调用模型决定是否执行工具（最后一轮强制卸下工具收口输出文本，避免步数耗尽报错冲突）
 * 2. 对写操作工具（mode === "write"）触发 HITL 拦截，通过 SSE 下发确认卡片并暂停执行
 * 3. 对只读工具做 Zod 参数校验 + 超时保护；出错时将可读错误回传模型自纠错
 */
export async function runReActLoop(options: ReActLoopOptions): Promise<ReActLoopResult> {
  const maxSteps = Math.max(options.maxSteps ?? config.AGENT_MAX_STEPS, 2);
  const toolMap = new Map(options.tools.map((t) => [t.name, t]));
  const openAITools: ChatCompletionTool[] = options.tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parametersJsonSchema,
    },
  }));

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: options.systemPrompt },
    { role: "user", content: options.userQuery },
  ];

  for (let step = 1; step <= maxSteps; step++) {
    if (options.signal.aborted) {
      throw new Error("REQUEST_ABORTED");
    }

    // 最后一步不再传入 tools，强制模型基于已有观察收敛总结，消除 MAX_STEPS_EXCEEDED 误报错
    const activeTools = step < maxSteps ? openAITools : [];
    const assistantMsg = await callWithTools(messages, activeTools, options.signal);
    if (!assistantMsg) {
      throw new Error("EMPTY_LLM_RESPONSE");
    }

    const toolCalls = activeTools.length > 0 ? (assistantMsg.tool_calls ?? []) : [];
    if (toolCalls.length === 0) {
      return { output: assistantMsg.content ?? "" };
    }

    messages.push({
      role: "assistant",
      content: assistantMsg.content ?? "",
      tool_calls: toolCalls,
    });

    for (const tc of toolCalls) {
      if (tc.type !== "function") continue;
      const toolName = tc.function.name;
      const tool = toolMap.get(toolName);

      if (!tool) {
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({ ok: false, error: `未知工具: ${toolName}，请检查可用工具列表。` }),
        });
        continue;
      }

      // 1) 解析并 Zod 校验工具参数（校验失败直接反馈给模型自纠错）
      let parsedArgs: Record<string, unknown>;
      try {
        const rawArgs = JSON.parse(tc.function.arguments || "{}");
        parsedArgs = tool.schema.parse(rawArgs);
      } catch (err) {
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: false,
            error: `参数校验失败: ${err instanceof Error ? err.message : String(err)}，请修正参数后重试。`,
          }),
        });
        continue;
      }

      // 2) 写操作触发 HITL 人工确认拦截
      if (tool.mode === "write") {
        const summary = tool.summarizeApproval
          ? tool.summarizeApproval(parsedArgs)
          : `即将执行写操作 ${toolName}，请确认参数无误。`;

        const approval = await approvalStore.create({
          sessionId: options.sessionId,
          userId: options.userId,
          agentName: options.agentName,
          toolName,
          args: parsedArgs,
          summary,
        });

        options.emit("approval_required", {
          approvalId: approval.approvalId,
          agent: options.agentName,
          tool: toolName,
          args: parsedArgs,
          summary,
        });

        return {
          output: `已为您准备好操作申请（${summary}），请在下方确认卡片中点击确认后正式提交。`,
          pendingApproval: {
            approvalId: approval.approvalId,
            tool: toolName,
            args: parsedArgs,
            summary,
          },
        };
      }

      // 3) 只读工具执行（带耗时监控与超时熔断）
      options.emit("tool_start", {
        stepId: options.stepId,
        agent: options.agentName,
        tool: toolName,
        args: parsedArgs,
      });

      const startedAt = Date.now();
      try {
        const result = await withTimeout(
          tool.execute(parsedArgs, { userId: options.userId, sessionId: options.sessionId }),
          config.AGENT_STEP_TIMEOUT_MS
        );
        const durationMs = Date.now() - startedAt;

        options.emit("tool_end", {
          stepId: options.stepId,
          agent: options.agentName,
          tool: toolName,
          ok: true,
          durationMs,
          summary: "查询成功",
        });

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({ ok: true, data: result }),
        });
      } catch (err) {
        const durationMs = Date.now() - startedAt;
        const errMsg = err instanceof Error ? err.message : String(err);

        options.emit("tool_end", {
          stepId: options.stepId,
          agent: options.agentName,
          tool: toolName,
          ok: false,
          durationMs,
          summary: errMsg,
        });

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({ ok: false, error: errMsg }),
        });
      }
    }
  }

  return {
    output: `（${options.agentName} 已达到最大推理步数 ${maxSteps}，仅基于已获取的部分观察结果汇总）`,
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`工具执行超时 (${ms}ms)`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}
