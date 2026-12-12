import { retrieveParentChildContext } from "../rag/ragService.js";
import type { AgentCard, AgentExecutionContext, AgentExecutionResult, SubAgent } from "../types/agent.js";

/**
 * PolicyAgent：物业政策与规章制度问答代理（父子分块 RAG）
 * 优先走 Qdrant 子块向量检索 → MySQL 父块回表去重；本地未启 Qdrant 时自动降级词法打分
 */
export class PolicyAgent implements SubAgent {
  readonly card: AgentCard = {
    name: "PolicyAgent",
    description: "基于父子分块 RAG 检索物业管理制度、装修时间规定、报修收费标准、停车规范等政策并输出引用溯源",
    supportedIntents: ["policy_qa"],
    skills: ["父子分块检索(Qdrant+MySQL)", "引用溯源", "政策问答"],
  };

  async execute(ctx: AgentExecutionContext): Promise<AgentExecutionResult> {
    ctx.emit("tool_start", {
      stepId: ctx.stepId,
      agent: this.card.name,
      tool: "rag_parent_child_search",
      args: { query: ctx.query },
    });

    const startedAt = Date.now();
    const retrieval = await retrieveParentChildContext({ query: ctx.query });

    ctx.emit("tool_end", {
      stepId: ctx.stepId,
      agent: this.card.name,
      tool: "rag_parent_child_search",
      ok: true,
      durationMs: Date.now() - startedAt,
      summary: `${retrieval.mode === "qdrant_parent_child" ? "Qdrant向量+MySQL父块" : "词法降级"}，召回 ${retrieval.sources.length} 条去重父块`,
    });

    if (retrieval.sources.length > 0) {
      ctx.emit("sources", { items: retrieval.sources });
    }

    return {
      agent: this.card.name,
      output: retrieval.contextText || "未在知识库中检索到相关政策条款。",
      sources: retrieval.sources,
    };
  }
}
