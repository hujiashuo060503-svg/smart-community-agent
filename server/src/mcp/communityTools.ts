import { z } from "zod";
import { communityRepo } from "../db/communityRepo.js";
import type { AgentTool } from "../types/agent.js";

// ==================== 只读工具 ====================

const QueryBillsSchema = z.object({
  billingMonth: z.string().optional().describe("账期，如 2026-12；不传则查全部"),
  status: z.enum(["unpaid", "paid", "overdue"]).optional().describe("缴费状态过滤"),
});

export const queryBillsTool: AgentTool<z.infer<typeof QueryBillsSchema>> = {
  name: "query_property_bills",
  description: "查询当前业主的物业费、车位费等账单明细及缴费状态",
  mode: "read",
  schema: QueryBillsSchema,
  parametersJsonSchema: {
    type: "object",
    properties: {
      billingMonth: { type: "string", description: "账期，格式 YYYY-MM，可选" },
      status: { type: "string", enum: ["unpaid", "paid", "overdue"], description: "状态过滤，可选" },
    },
  },
  async execute(args, meta) {
    return communityRepo.queryBills({
      userId: meta.userId,
      billingMonth: args.billingMonth,
      status: args.status,
    });
  },
};

const QueryAnnouncementsSchema = z.object({
  category: z.string().optional().describe("公告分类：停水停电/缴费通知/社区活动/安全提示"),
  keyword: z.string().optional().describe("关键词过滤"),
});

export const queryAnnouncementsTool: AgentTool<z.infer<typeof QueryAnnouncementsSchema>> = {
  name: "query_announcements",
  description: "查询小区最新公告通知（如停水停电、缴费通知、安全提示等）",
  mode: "read",
  schema: QueryAnnouncementsSchema,
  parametersJsonSchema: {
    type: "object",
    properties: {
      category: { type: "string", description: "公告分类，可选" },
      keyword: { type: "string", description: "搜索关键词，可选" },
    },
  },
  async execute(args) {
    return communityRepo.queryAnnouncements({
      category: args.category,
      keyword: args.keyword,
    });
  },
};

const QueryRepairsSchema = z.object({
  status: z.enum(["pending", "processing", "replied", "closed"]).optional(),
});

export const queryRepairsTool: AgentTool<z.infer<typeof QueryRepairsSchema>> = {
  name: "query_repair_orders",
  description: "查询当前业主提交的报修工单及处理进度（待受理/处理中/已回复/已关闭）",
  mode: "read",
  schema: QueryRepairsSchema,
  parametersJsonSchema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["pending", "processing", "replied", "closed"] },
    },
  },
  async execute(args, meta) {
    return communityRepo.queryRepairOrders({
      userId: meta.userId,
      status: args.status,
    });
  },
};

// ==================== 写操作工具（强制走 HITL 确认） ====================

const CreateRepairSchema = z.object({
  category: z.enum(["水电", "门禁", "电梯", "公区设施"]),
  location: z.string().min(2),
  description: z.string().min(4),
  urgency: z.enum(["normal", "urgent"]).default("normal"),
});

export const createRepairTool: AgentTool<z.infer<typeof CreateRepairSchema>> = {
  name: "create_repair_order",
  description: "为业主创建一条新的物业报修工单（信息齐备时请直接调用本工具，系统底层会自动拦截并弹出 HITL 人工确认卡片）",
  mode: "write",
  schema: CreateRepairSchema,
  parametersJsonSchema: {
    type: "object",
    required: ["category", "location", "description"],
    properties: {
      category: { type: "string", enum: ["水电", "门禁", "电梯", "公区设施"] },
      location: { type: "string", description: "具体故障位置，如 3栋2单元502厨房" },
      description: { type: "string", description: "故障现象描述" },
      urgency: { type: "string", enum: ["normal", "urgent"], description: "紧急程度" },
    },
  },
  summarizeApproval(args) {
    return `提交【${args.category}/${args.urgency === "urgent" ? "急修" : "普通"}】报修单：位置「${args.location}」，内容「${args.description}」`;
  },
  async execute(args, meta) {
    return communityRepo.createRepairOrder({
      userId: meta.userId,
      category: args.category,
      location: args.location,
      description: args.description,
      urgency: args.urgency,
    });
  },
};

const CreateComplaintSchema = z.object({
  category: z.enum(["噪音", "停车", "卫生", "服务态度"]),
  content: z.string().min(4),
});

export const createComplaintTool: AgentTool<z.infer<typeof CreateComplaintSchema>> = {
  name: "create_complaint",
  description: "为业主提交一条物业投诉建议单（信息齐备时请直接调用本工具，系统底层会自动拦截并弹出 HITL 人工确认卡片）",
  mode: "write",
  schema: CreateComplaintSchema,
  parametersJsonSchema: {
    type: "object",
    required: ["category", "content"],
    properties: {
      category: { type: "string", enum: ["噪音", "停车", "卫生", "服务态度"] },
      content: { type: "string", description: "投诉建议具体内容" },
    },
  },
  summarizeApproval(args) {
    return `提交【${args.category}】类投诉建议：「${args.content}」`;
  },
  async execute(args, meta) {
    return communityRepo.createComplaint({
      userId: meta.userId,
      category: args.category,
      content: args.content,
    });
  },
};

export const ALL_COMMUNITY_TOOLS: AgentTool<any>[] = [
  queryBillsTool,
  queryAnnouncementsTool,
  queryRepairsTool,
  createRepairTool,
  createComplaintTool,
];

export function findCommunityToolByName(name: string): AgentTool<any> | undefined {
  return ALL_COMMUNITY_TOOLS.find((t) => t.name === name);
}
