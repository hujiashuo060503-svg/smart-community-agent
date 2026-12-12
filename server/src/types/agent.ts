import { z } from "zod";
import type { SSEEmitter } from "./sse.js";

export const IntentTypeSchema = z.enum([
  "policy_qa",     // 物业政策/装修/报修规范问答（走父子分块 RAG）
  "announcement",  // 社区最新公告查询（如停水停电）
  "billing",       // 物业费/车位费账单查询
  "repair_query",  // 报修工单进度查询
  "repair_create", // 提交新报修（写操作 -> HITL）
  "complaint",     // 投诉查询或提交（提交走 HITL）
  "out_of_scope",  // 超出社区服务范围
]);

export type IntentType = z.infer<typeof IntentTypeSchema>;

export const IntentResultSchema = z.object({
  intents: z.array(IntentTypeSchema).min(1),
  queries: z.record(z.string(), z.string()).default({}),
  entities: z.record(z.string(), z.string()).default({}),
  preferences: z.record(z.string(), z.string()).default({}),
  hasDependency: z.boolean().default(false),
  followUp: z.string().nullable().default(null),
});

export type IntentResult = z.infer<typeof IntentResultSchema>;

export const PlanStepSchema = z.object({
  id: z.string(),
  agent: z.enum(["PolicyAgent", "ServiceAgent", "BillingAgent"]),
  intent: IntentTypeSchema,
  query: z.string(),
  dependsOn: z.array(z.string()).default([]),
});

export const PlanResultSchema = z.object({
  steps: z.array(PlanStepSchema).min(1),
});

export type PlanStep = z.infer<typeof PlanStepSchema>;
export type PlanResult = z.infer<typeof PlanResultSchema>;

export interface AgentCard {
  name: "PolicyAgent" | "ServiceAgent" | "BillingAgent";
  description: string;
  supportedIntents: IntentType[];
  skills: string[];
}

export interface AgentExecutionContext {
  userId: string;
  sessionId: string;
  stepId?: string;
  query: string;
  memoryContext: string;
  previousObservations?: Record<string, string>;
  emit: SSEEmitter;
  signal: AbortSignal;
}

export interface AgentExecutionResult {
  agent: AgentCard["name"];
  output: string;
  pendingApproval?: {
    approvalId: string;
    tool: string;
    args: Record<string, unknown>;
    summary: string;
  };
  sources?: Array<{
    index: number;
    parentId: number;
    docTitle: string;
    sectionTitle?: string;
    snippet: string;
    score?: number;
  }>;
}

export interface SubAgent {
  readonly card: AgentCard;
  execute(ctx: AgentExecutionContext): Promise<AgentExecutionResult>;
}

/**
 * 工具定义：区分 read（自动执行）与 write（触发 HITL 人工确认）
 */
export interface AgentTool<TArgs extends Record<string, unknown> = Record<string, unknown>> {
  name: string;
  description: string;
  mode: "read" | "write";
  schema: z.ZodType<TArgs, z.ZodTypeDef, unknown>;
  parametersJsonSchema: Record<string, unknown>;
  summarizeApproval?: (args: TArgs) => string;
  execute: (args: TArgs, meta: { userId: string; sessionId: string }) => Promise<unknown>;
}
