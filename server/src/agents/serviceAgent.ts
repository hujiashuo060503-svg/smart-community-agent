import { runReActLoop } from "../core/reactLoop.js";
import {
  createComplaintTool,
  createRepairTool,
  queryRepairsTool,
} from "../mcp/communityTools.js";
import type { AgentCard, AgentExecutionContext, AgentExecutionResult, SubAgent } from "../types/agent.js";

/**
 * ServiceAgent：报修与投诉工单子代理
 * - 查询工单自动执行
 * - 创建报修 / 提交投诉走 HITL 人工确认拦截
 */
export class ServiceAgent implements SubAgent {
  readonly card: AgentCard = {
    name: "ServiceAgent",
    description: "负责物业报修进度查询、提交新报修工单以及物业投诉建议受理",
    supportedIntents: ["repair_query", "repair_create", "complaint"],
    skills: ["报修查询", "报修提交(HITL)", "投诉提交(HITL)"],
  };

  async execute(ctx: AgentExecutionContext): Promise<AgentExecutionResult> {
    const prevContext = ctx.previousObservations
      ? `\n\n【前置步骤观察结果】\n${JSON.stringify(ctx.previousObservations, null, 2)}`
      : "";

    const result = await runReActLoop({
      agentName: this.card.name,
      systemPrompt:
        "你是智慧社区工单管家（ServiceAgent）。根据业主诉求直接选择合适的工单工具执行。重要规则：只要报修已明确故障位置与现象、或投诉已明确具体内容，必须立即调用 create_repair_order 或 create_complaint 工具，系统底层会自动触发 HITL 人工确认卡片拦截，切勿跳过工具调用而用纯文本反复向用户口头确认；仅当缺少关键信息（如报修未提供故障位置）时才追问，不要编造位置。",
      userQuery: `${ctx.query}${prevContext}\n\n${ctx.memoryContext}`,
      tools: [queryRepairsTool, createRepairTool, createComplaintTool],
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      stepId: ctx.stepId,
      emit: ctx.emit,
      signal: ctx.signal,
    });

    return {
      agent: this.card.name,
      output: result.output,
      pendingApproval: result.pendingApproval,
    };
  }
}
