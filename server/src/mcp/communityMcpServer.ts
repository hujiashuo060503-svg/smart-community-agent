import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { approvalStore } from "../core/approvalStore.js";
import { initDatabase } from "../db/mysql.js";
import {
  createComplaintTool,
  createRepairTool,
  queryAnnouncementsTool,
  queryBillsTool,
  queryRepairsTool,
} from "./communityTools.js";

const DEFAULT_MCP_USER = process.env.MCP_DEFAULT_USER_ID || "u_1001";

/**
 * 标准社区业务 MCP Server（基于 @modelcontextprotocol/sdk，stdio 传输）
 * - 支持显式传入 userId（默认读取 MCP_DEFAULT_USER_ID）
 * - 写操作默认生成 HITL 待审批单，仅在 confirmed=true 时正式落库，与 Web 端保持一致的安全边界
 */
const server = new McpServer({
  name: "smart-community-mcp",
  version: "0.2.0",
});

server.tool(
  "query_property_bills",
  "查询业主物业费/车位费账单",
  {
    userId: z.string().default(DEFAULT_MCP_USER),
    billingMonth: z.string().optional(),
    status: z.enum(["unpaid", "paid", "overdue"]).optional(),
  },
  async ({ userId, ...args }) => {
    const data = await queryBillsTool.execute(args, { userId, sessionId: "mcp" });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "query_announcements",
  "查询小区最新公告（停水停电、安全提示等）",
  {
    category: z.string().optional(),
    keyword: z.string().optional(),
  },
  async (args) => {
    const data = await queryAnnouncementsTool.execute(args, {
      userId: DEFAULT_MCP_USER,
      sessionId: "mcp",
    });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "query_repair_orders",
  "查询报修工单进度",
  {
    userId: z.string().default(DEFAULT_MCP_USER),
    status: z.enum(["pending", "processing", "replied", "closed"]).optional(),
  },
  async ({ userId, ...args }) => {
    const data = await queryRepairsTool.execute(args, { userId, sessionId: "mcp" });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "create_repair_order",
  "创建物业报修工单（默认触发 HITL 预审，confirmed=true 时正式提交）",
  {
    userId: z.string().default(DEFAULT_MCP_USER),
    category: z.enum(["水电", "门禁", "电梯", "公区设施"]),
    location: z.string().min(2),
    description: z.string().min(4),
    urgency: z.enum(["normal", "urgent"]).default("normal"),
    confirmed: z.boolean().default(false).describe("是否已经过用户明确确认"),
  },
  async ({ userId, confirmed, ...args }) => {
    if (!confirmed) {
      const summary = createRepairTool.summarizeApproval
        ? createRepairTool.summarizeApproval(args)
        : `提交报修工单：${args.location}`;
      const approval = await approvalStore.create({
        sessionId: "mcp",
        userId,
        agentName: "ServiceAgent",
        toolName: createRepairTool.name,
        args,
        summary,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: "approval_required",
                approvalId: approval.approvalId,
                summary,
                hint: "请向用户确认参数无误后，以 confirmed=true 重新调用完成正式提交。",
              },
              null,
              2
            ),
          },
        ],
      };
    }
    const data = await createRepairTool.execute(args, { userId, sessionId: "mcp" });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "create_complaint",
  "提交物业投诉建议（默认触发 HITL 预审，confirmed=true 时正式提交）",
  {
    userId: z.string().default(DEFAULT_MCP_USER),
    category: z.enum(["噪音", "停车", "卫生", "服务态度"]),
    content: z.string().min(4),
    confirmed: z.boolean().default(false).describe("是否已经过用户明确确认"),
  },
  async ({ userId, confirmed, ...args }) => {
    if (!confirmed) {
      const summary = createComplaintTool.summarizeApproval
        ? createComplaintTool.summarizeApproval(args)
        : `提交投诉建议：${args.category}`;
      const approval = await approvalStore.create({
        sessionId: "mcp",
        userId,
        agentName: "ServiceAgent",
        toolName: createComplaintTool.name,
        args,
        summary,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: "approval_required",
                approvalId: approval.approvalId,
                summary,
                hint: "请向用户确认参数无误后，以 confirmed=true 重新调用完成正式提交。",
              },
              null,
              2
            ),
          },
        ],
      };
    }
    const data = await createComplaintTool.execute(args, { userId, sessionId: "mcp" });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

async function main() {
  await initDatabase();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("MCP Server 启动失败:", err);
  process.exit(1);
});
