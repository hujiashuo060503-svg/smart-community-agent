import { getSubAgent, INTENT_TO_AGENT, listAgentCards } from "../agents/registry.js";
import {
  IntentResultSchema,
  PlanResultSchema,
  type AgentExecutionResult,
  type IntentResult,
  type IntentType,
  type PlanStep,
} from "../types/agent.js";
import type { SSEEmitter } from "../types/sse.js";
import { callStructuredJSON, streamText } from "./llm.js";
import { memoryStore } from "./memory.js";

const GREETING_PATTERNS = [
  /^(你好|您好|hi|hello|hey|在吗|在不在|早上好|下午好|晚上好)[呀啊呢哈！!？?。.~～\s]*$/i,
];

export interface HandleChatInput {
  userId: string;
  sessionId: string;
  message: string;
  emit: SSEEmitter;
  signal: AbortSignal;
}

type ActionableIntent = Exclude<IntentType, "out_of_scope">;

function isActionableIntent(intent: IntentType): intent is ActionableIntent {
  return intent !== "out_of_scope";
}

/**
 * 核心多智能体编排引擎：
 * 1. 问候语规则短路（省 Token + 零延迟）
 * 2. 意图识别 + 结构化实体/偏好抽取（Zod 强校验，闭环写入三层记忆）
 * 3. 启发式路由：简单单意图跳过 Planner（省 1 次 LLM 调用）；多意图/有依赖走 Planner DAG
 * 4. 拓扑分层 + Promise.all 并发执行无依赖子代理（自动对齐 Agent 职责边界）
 * 5. 流式汇总生成（带 RAG 引用溯源与多写操作并发 HITL 暂停透传）
 */
export async function handleChatStream(input: HandleChatInput): Promise<void> {
  const startedAt = Date.now();
  const { userId, sessionId, message, emit, signal } = input;
  const trimmed = message.trim();

  // [0] 高频问候语规则短路
  if (GREETING_PATTERNS.some((re) => re.test(trimmed))) {
    await memoryStore.addMessage(userId, sessionId, "user", trimmed);
    const reply =
      "你好！我是「智居 Copilot」智慧社区助手，可以帮你查物业账单、小区停水停电公告、装修/报修制度，也可以帮你提交报修与投诉工单。请问有什么可以帮您？";
    emit("route", { intents: ["greeting"], skipPlanning: true, reason: "问候语规则短路" });
    emit("delta", { content: reply });
    await memoryStore.addMessage(userId, sessionId, "assistant", reply);
    emit("done", { sessionId, latencyMs: Date.now() - startedAt, skippedPlanning: true });
    return;
  }

  // 先读取历史三层记忆快照，再落库当前轮用户输入，防止当前多意图原话在子代理上下文中重复污染
  const memoryContext = await memoryStore.buildPromptContext(userId, sessionId);
  await memoryStore.addMessage(userId, sessionId, "user", trimmed);

  // [1] 意图识别 + 实体与长期偏好抽取
  const intentResult = await recognizeIntent(trimmed, memoryContext, signal);
  const uniqueIntents = [...new Set(intentResult.intents)];
  intentResult.intents = uniqueIntents;

  // 将提取到的楼栋房号/账期/工单号写入任务实体记忆层，用户偏好写入长期画像层
  if (Object.keys(intentResult.entities).length > 0) {
    await memoryStore.recordEntities(
      userId,
      sessionId,
      uniqueIntents.join("+"),
      intentResult.entities
    );
  }
  if (Object.keys(intentResult.preferences).length > 0) {
    await memoryStore.updateUserProfile(userId, intentResult.preferences);
  }

  if (intentResult.followUp) {
    emit("route", { intents: uniqueIntents, skipPlanning: true, reason: "信息缺失需追问" });
    emit("delta", { content: intentResult.followUp });
    await memoryStore.addMessage(userId, sessionId, "assistant", intentResult.followUp);
    emit("done", { sessionId, latencyMs: Date.now() - startedAt, skippedPlanning: true });
    return;
  }

  const actionableIntents = uniqueIntents.filter(isActionableIntent);
  if (actionableIntents.length === 0) {
    const reply = "抱歉，我目前仅支持智慧社区物业相关服务（账单、公告、政策制度、报修与投诉工单）。";
    emit("route", { intents: ["out_of_scope"], skipPlanning: true, reason: "超出业务域" });
    emit("delta", { content: reply });
    await memoryStore.addMessage(userId, sessionId, "assistant", reply);
    emit("done", { sessionId, latencyMs: Date.now() - startedAt, skippedPlanning: true });
    return;
  }

  // 若本轮抽取了新实体/偏好，刷新一次上下文供下游子代理立即感知
  const subAgentMemoryContext =
    Object.keys(intentResult.entities).length > 0 || Object.keys(intentResult.preferences).length > 0
      ? await memoryStore.buildPromptContext(userId, sessionId)
      : memoryContext;

  // [2] 启发式路由判断：单可执行意图且无依赖 -> 跳过 Planner
  const skipPlanning = !intentResult.hasDependency && actionableIntents.length <= 1;
  emit("route", {
    intents: actionableIntents,
    skipPlanning,
    reason: skipPlanning ? "单意图/无依赖，直连子代理省去 Planner 调用" : "多意图或存在前后依赖，启用 DAG 规划",
  });

  // [3] 构建执行步骤（直接构造 vs Planner 生成 DAG，并强制校验 Agent 职责对齐）
  const buildDirectSteps = (): PlanStep[] =>
    actionableIntents.map((intent, idx) => ({
      id: `s${idx + 1}`,
      agent: INTENT_TO_AGENT[intent],
      intent,
      query: intentResult.queries[intent] || trimmed,
      dependsOn: [],
    }));

  let steps: PlanStep[];
  if (skipPlanning) {
    steps = buildDirectSteps();
  } else {
    const planned = await buildExecutionPlan(trimmed, intentResult, memoryContext, signal);
    const sanitized = planned.steps
      .filter((s): s is PlanStep & { intent: ActionableIntent } => isActionableIntent(s.intent))
      .map((s) => ({
        ...s,
        agent: INTENT_TO_AGENT[s.intent],
      }));
    steps = sanitized.length > 0 ? sanitized : buildDirectSteps();
  }

  if (!skipPlanning) {
    emit("plan", {
      steps: steps.map((s) => ({
        id: s.id,
        agent: s.agent,
        query: s.query,
        dependsOn: s.dependsOn,
      })),
    });
  }

  // [4] 按 dependsOn 拓扑分层 + 组内 Promise.all 并行执行
  const observations: Record<string, string> = {};
  const results: AgentExecutionResult[] = [];
  const layers = groupStepsByDependency(steps);

  for (const layer of layers) {
    const layerResults = await Promise.all(
      layer.map(async (step) => {
        const subAgent = getSubAgent(step.agent);
        const res = await subAgent.execute({
          userId,
          sessionId,
          stepId: step.id,
          query: step.query,
          memoryContext: subAgentMemoryContext,
          previousObservations: Object.keys(observations).length > 0 ? { ...observations } : undefined,
          emit,
          signal,
        });
        observations[step.id] = `[${step.agent}] ${res.output}`;
        return res;
      })
    );
    results.push(...layerResults);
  }

  // 若存在 1 个或多个写操作触发了 HITL 确认，汇总展示所有已生成的确认提示与并行只读结果
  const pendingList = results.filter((r) => Boolean(r.pendingApproval));
  if (pendingList.length > 0) {
    const notice = results.map((r) => r.output).join("\n\n");
    emit("delta", { content: notice });
    await memoryStore.addMessage(userId, sessionId, "assistant", notice);
    emit("done", { sessionId, latencyMs: Date.now() - startedAt, skippedPlanning: skipPlanning });
    return;
  }

  // [5] 流式汇总最终回复（要求保留 RAG 引用标号 [1][2]）
  const evidence = results.map((r) => `【${r.agent} 返回】\n${r.output}`).join("\n\n");
  const finalReply = await streamText(
    [
      {
        role: "system",
        content:
          "你是智慧社区助手「智居 Copilot」。请基于各子代理返回的真实结果，用清晰、礼貌、分点的中文汇总回答业主。严禁编造未出现的金额、时间或条款；若参考了带 [1]、[2] 编号的政策条款，请在正文中保留对应引用标号。",
      },
      {
        role: "user",
        content: `业主问题：${trimmed}\n\n子代理执行结果：\n${evidence}`,
      },
    ],
    (chunk) => emit("delta", { content: chunk }),
    signal
  );

  await memoryStore.addMessage(userId, sessionId, "assistant", finalReply);
  emit("done", { sessionId, latencyMs: Date.now() - startedAt, skippedPlanning: skipPlanning });
}

async function recognizeIntent(
  userMessage: string,
  memoryContext: string,
  signal: AbortSignal
): Promise<IntentResult> {
  return callStructuredJSON(
    [
      {
        role: "system",
        content: `你是智慧社区意图路由与实体抽取器。请严格输出 JSON，字段：
- intents: 去重数组，元素限定为 policy_qa / announcement / billing / repair_query / repair_create / complaint / out_of_scope
- queries: 对象，为每个 intent 提炼清晰独立的子查询语句（若结合了历史实体请补全指代）
- entities: 对象（键值均为字符串），提取本轮出现的业务实体，如 location(楼栋单元房号)、billingMonth(YYYY-MM)、category(类别)、orderNo(工单号)，无则 {}
- preferences: 对象（键值均为字符串），仅当业主明确表达长期个人偏好（如 preferred_visit_time 方便上门时间、contact_method 联系方式偏好）时提取，无则 {}
- hasDependency: 布尔值，若后一步依赖前一步结论（如先查政策是否违规再决定是否投诉）则为 true
- followUp: 字符串或 null，仅当用户表达极度模糊无法判断意图时给出追问，否则为 null`,
      },
      {
        role: "user",
        content: `${memoryContext}\n\n当前用户输入：${userMessage}`,
      },
    ],
    IntentResultSchema,
    signal
  );
}

async function buildExecutionPlan(
  userMessage: string,
  intentResult: IntentResult,
  memoryContext: string,
  signal: AbortSignal
) {
  const agentDesc = listAgentCards()
    .map((c) => `- ${c.name}: ${c.description}（支持意图: ${c.supportedIntents.join(", ")}）`)
    .join("\n");

  return callStructuredJSON(
    [
      {
        role: "system",
        content: `你是任务规划器（Planner）。可用子代理：\n${agentDesc}\n\n请严格输出 JSON：{"steps":[{"id":"s1","agent":"PolicyAgent","intent":"policy_qa","query":"...","dependsOn":[]}]}。无依赖的步骤 dependsOn 设为空数组以便并发执行。`,
      },
      {
        role: "user",
        content: `${memoryContext}\n\n用户原话：${userMessage}\n意图分析：${JSON.stringify(intentResult)}`,
      },
    ],
    PlanResultSchema,
    signal
  );
}

/**
 * 拓扑分层：同层无依赖可 Promise.all 并发，存在环时兜底按原序退化
 */
function groupStepsByDependency(steps: PlanStep[]): PlanStep[][] {
  const remaining = new Map(steps.map((s) => [s.id, s]));
  const completed = new Set<string>();
  const layers: PlanStep[][] = [];

  while (remaining.size > 0) {
    const ready: PlanStep[] = [];
    for (const step of remaining.values()) {
      const depsMet = step.dependsOn.every((dep) => completed.has(dep) || !remaining.has(dep));
      if (depsMet) ready.push(step);
    }

    if (ready.length === 0) {
      layers.push([...remaining.values()]);
      break;
    }

    layers.push(ready);
    for (const s of ready) {
      completed.add(s.id);
      remaining.delete(s.id);
    }
  }

  return layers;
}
