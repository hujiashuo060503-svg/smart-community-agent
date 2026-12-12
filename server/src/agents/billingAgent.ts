import { runReActLoop } from "../core/reactLoop.js";
import { queryAnnouncementsTool, queryBillsTool } from "../mcp/communityTools.js";
import type { AgentCard, AgentExecutionContext, AgentExecutionResult, SubAgent } from "../types/agent.js";

/**
 * BillingAgent：物业账单与社区公告查询子代理（纯只读）
 */
export class BillingAgent implements SubAgent {
  readonly card: AgentCard = {
    name: "BillingAgent",
    description: "负责查询业主物业费/车位费账单状态，以及小区停水停电、安全提示等最新公告",
    supportedIntents: ["billing", "announcement"],
    skills: ["账单查询", "社区公告检索"],
  };

  async execute(ctx: AgentExecutionContext): Promise<AgentExecutionResult> {
    const today = new Date().toISOString().slice(0, 10);
    const result = await runReActLoop({
      agentName: this.card.name,
      systemPrompt: `你是智慧社区账单与公告助手（BillingAgent），当前系统日期为 ${today}。请优先调用工具查询真实数据，严禁凭空编造费用金额或停水时间；当业主提到月份未指明年份时优先使用当前年份（${today.slice(0, 4)}）或省略 billingMonth 查全部后筛选。汇总结果清晰列出金额、状态或时间。`,
      userQuery: `${ctx.query}\n\n${ctx.memoryContext}`,
      tools: [queryBillsTool, queryAnnouncementsTool],
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      stepId: ctx.stepId,
      emit: ctx.emit,
      signal: ctx.signal,
    });

    return {
      agent: this.card.name,
      output: result.output,
    };
  }
}
