import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { listAgentCards } from "../agents/registry.js";
import { config } from "../config.js";
import { approvalStore } from "../core/approvalStore.js";
import { memoryStore } from "../core/memory.js";
import { handleChatStream } from "../core/orchestrator.js";
import { findCommunityToolByName } from "../mcp/communityTools.js";
import { createSSEEmitter } from "../types/sse.js";

export const chatRouter = Router();

/**
 * 可选 Bearer Token 网关鉴权 + x-user-id 身份一致性校验中间件
 * （当环境变量配置了 API_AUTH_TOKEN 时强制验签；同时拒绝 header 与 body userId 不一致的伪造请求）
 */
function guardApiAccess(req: Request, res: Response, next: NextFunction): void {
  if (config.API_AUTH_TOKEN) {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (token !== config.API_AUTH_TOKEN) {
      res.status(401).json({ code: 401, message: "未授权的访问令牌", data: null });
      return;
    }
  }

  const headerUserId = typeof req.headers["x-user-id"] === "string" ? req.headers["x-user-id"].trim() : "";
  const bodyUserId = typeof req.body?.userId === "string" ? req.body.userId.trim() : "";
  const queryUserId = typeof req.query?.userId === "string" ? req.query.userId.trim() : "";

  if (headerUserId && bodyUserId && headerUserId !== bodyUserId) {
    res.status(403).json({ code: 403, message: "请求头身份与参数 userId 不一致", data: null });
    return;
  }
  if (headerUserId && queryUserId && headerUserId !== queryUserId) {
    res.status(403).json({ code: 403, message: "请求头身份与查询 userId 不一致", data: null });
    return;
  }
  next();
}

chatRouter.use(guardApiAccess);

const ChatStreamBodySchema = z.object({
  userId: z.string().min(1).max(64).default("u_1001"),
  sessionId: z.string().min(1).max(64).default("sess_default"),
  message: z.string().min(1, "消息不能为空").max(4000),
});

const ApproveBodySchema = z.object({
  userId: z.string().min(1).max(64).default("u_1001"),
  approvalId: z.string().min(1),
  approved: z.boolean(),
});

const ProfileBodySchema = z.object({
  userId: z.string().min(1).max(64).default("u_1001"),
  profile: z.record(z.string(), z.string()),
});

const ClearMemoryBodySchema = z.object({
  userId: z.string().min(1).max(64).default("u_1001"),
  sessionId: z.string().min(1).max(64).default("sess_default"),
});

/**
 * 核心 SSE 流式对话接口
 * 客户端断开连接时自动触发 AbortController 中断下游 LLM / 工具请求
 */
chatRouter.post("/chat/stream", async (req, res) => {
  const parsed = ChatStreamBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ code: 400, message: "参数校验失败", data: parsed.error.flatten() });
    return;
  }

  const emit = createSSEEmitter(res);
  const abortController = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  try {
    await handleChatStream({
      userId: parsed.data.userId,
      sessionId: parsed.data.sessionId,
      message: parsed.data.message,
      emit,
      signal: abortController.signal,
    });
  } catch (err) {
    if (!abortController.signal.aborted) {
      const code =
        (err as Error & { code?: string })?.code === "SESSION_FORBIDDEN"
          ? "SESSION_FORBIDDEN"
          : "ORCHESTRATOR_ERROR";
      emit("error", {
        code,
        message: err instanceof Error ? err.message : "服务内部异常",
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

/**
 * HITL 人工确认接口：带发起人归属校验、TTL 过期检查与并发防重放原子抢占锁
 */
chatRouter.post("/chat/approve", async (req, res) => {
  const parsed = ApproveBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ code: 400, message: "参数校验失败", data: parsed.error.flatten() });
    return;
  }

  const claim = await approvalStore.claimPending(parsed.data.approvalId, parsed.data.userId);
  if (!claim.ok) {
    const statusMap = {
      not_found: { http: 404, msg: "审批单不存在" },
      already_resolved: { http: 409, msg: "该审批单已处理，请勿重复提交" },
      in_progress: { http: 409, msg: "审批单正在执行中，请勿并发点击" },
      forbidden: { http: 403, msg: "无权操作其他业主发起的审批单" },
      expired: { http: 410, msg: "该审批单已超时失效，请重新发起申请" },
    } as const;
    const info = statusMap[claim.reason];
    res.status(info.http).json({ code: info.http, message: info.msg, data: null });
    return;
  }

  const { record } = claim;

  if (!parsed.data.approved) {
    await approvalStore.resolve(record.approvalId, "rejected");
    await memoryStore.addMessage(
      record.userId,
      record.sessionId,
      "assistant",
      `已取消操作：${record.summary}`
    );
    res.json({ code: 0, message: "已取消该操作", data: { status: "rejected" } });
    return;
  }

  const tool = findCommunityToolByName(record.toolName);
  if (!tool) {
    approvalStore.releaseLock(record.approvalId);
    res.status(500).json({ code: 500, message: `找不到工具 ${record.toolName}`, data: null });
    return;
  }

  try {
    const result = await tool.execute(record.args, {
      userId: record.userId,
      sessionId: record.sessionId,
    });
    const resolved = await approvalStore.resolve(record.approvalId, "approved", result);
    if (!resolved) {
      res.status(409).json({ code: 409, message: "审批状态冲突，请刷新后重试", data: null });
      return;
    }

    // 将执行生成的工单号/投诉单号沉淀入任务实体记忆层，支撑多轮指代追问
    if (result && typeof result === "object") {
      const rObj = result as Record<string, unknown>;
      const entityPatch: Record<string, string> = {};
      if (typeof rObj.orderNo === "string") entityPatch.orderNo = rObj.orderNo;
      if (typeof rObj.complaintNo === "string") entityPatch.complaintNo = rObj.complaintNo;
      if (typeof rObj.location === "string") entityPatch.location = rObj.location;
      if (typeof rObj.category === "string") entityPatch.category = rObj.category;
      await memoryStore.recordEntities(
        record.userId,
        record.sessionId,
        record.toolName,
        entityPatch
      );
    }

    await memoryStore.addMessage(
      record.userId,
      record.sessionId,
      "assistant",
      `操作已确认并执行成功：${record.summary}，结果：${JSON.stringify(result)}`
    );
    res.json({ code: 0, message: "执行成功", data: { status: "approved", result } });
  } catch (err) {
    approvalStore.releaseLock(record.approvalId);
    res.status(500).json({
      code: 500,
      message: err instanceof Error ? err.message : "工具执行失败",
      data: null,
    });
  }
});

chatRouter.get("/agents", (_req, res) => {
  res.json({ code: 0, message: "ok", data: listAgentCards() });
});

chatRouter.get("/memory", async (req, res) => {
  try {
    const userId = String(req.query.userId || "u_1001");
    const sessionId = String(req.query.sessionId || "sess_default");
    res.json({ code: 0, message: "ok", data: await memoryStore.getSnapshot(userId, sessionId) });
  } catch (err) {
    const status = (err as Error & { code?: string })?.code === "SESSION_FORBIDDEN" ? 403 : 500;
    res.status(status).json({
      code: status,
      message: err instanceof Error ? err.message : "读取记忆失败",
      data: null,
    });
  }
});

chatRouter.post("/memory/profile", async (req, res) => {
  const parsed = ProfileBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ code: 400, message: "参数校验失败", data: parsed.error.flatten() });
    return;
  }
  await memoryStore.updateUserProfile(parsed.data.userId, parsed.data.profile);
  res.json({ code: 0, message: "用户偏好已更新", data: null });
});

chatRouter.post("/memory/clear", async (req, res) => {
  const parsed = ClearMemoryBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ code: 400, message: "参数校验失败", data: parsed.error.flatten() });
    return;
  }
  try {
    await memoryStore.clearSession(parsed.data.userId, parsed.data.sessionId);
    res.json({ code: 0, message: "当前会话记忆已清空", data: null });
  } catch (err) {
    const status = (err as Error & { code?: string })?.code === "SESSION_FORBIDDEN" ? 403 : 500;
    res.status(status).json({
      code: status,
      message: err instanceof Error ? err.message : "清空会话失败",
      data: null,
    });
  }
});
