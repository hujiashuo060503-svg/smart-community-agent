import crypto from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { config } from "../config.js";
import { dbExecute, dbQuery, isDbReady } from "../db/mysql.js";

export interface PendingApprovalRecord {
  approvalId: string;
  sessionId: string;
  userId: string;
  agentName: string;
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  status: "pending" | "approved" | "rejected" | "expired";
  createdAt: string;
  result?: unknown;
}

export type ClaimApprovalResult =
  | { ok: true; record: PendingApprovalRecord }
  | {
      ok: false;
      reason: "not_found" | "already_resolved" | "in_progress" | "forbidden" | "expired";
    };

/**
 * HITL 人工确认状态存储：
 * - 优先持久化到 MySQL tool_approvals 表，未启 MySQL 时回退内存
 * - 支持发起人 userId 归属校验、TTL 自动过期与并发防重放原子锁
 */
class ApprovalStore {
  private readonly records = new Map<string, PendingApprovalRecord>();
  private readonly executingLocks = new Set<string>();

  private isExpired(createdAt: string): boolean {
    const normalized = createdAt.includes("T") ? createdAt : createdAt.replace(" ", "T");
    const ts = new Date(normalized).getTime();
    if (Number.isNaN(ts)) return false;
    return Date.now() - ts > config.APPROVAL_TTL_MS;
  }

  async create(
    input: Omit<PendingApprovalRecord, "approvalId" | "status" | "createdAt">
  ): Promise<PendingApprovalRecord> {
    const approvalId = `apr_${crypto.randomBytes(6).toString("hex")}`;
    const record: PendingApprovalRecord = {
      ...input,
      approvalId,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.records.set(approvalId, record);

    if (isDbReady()) {
      await dbExecute(
        `INSERT INTO tool_approvals (approval_id, session_id, user_id, agent_name, tool_name, args_json, summary, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [
          record.approvalId,
          record.sessionId,
          record.userId,
          record.agentName,
          record.toolName,
          JSON.stringify(record.args),
          record.summary,
        ]
      );
    }
    return record;
  }

  async get(approvalId: string): Promise<PendingApprovalRecord | undefined> {
    const cached = this.records.get(approvalId);
    if (cached) return cached;

    if (!isDbReady()) return undefined;
    const rows = await dbQuery<RowDataPacket[]>(
      `SELECT approval_id, session_id, user_id, agent_name, tool_name, args_json, summary, status, result_json,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM tool_approvals WHERE approval_id = ? LIMIT 1`,
      [approvalId]
    );
    const r = rows[0];
    if (!r) return undefined;

    const record: PendingApprovalRecord = {
      approvalId: String(r.approval_id),
      sessionId: String(r.session_id),
      userId: String(r.user_id),
      agentName: String(r.agent_name),
      toolName: String(r.tool_name),
      args:
        typeof r.args_json === "string"
          ? (JSON.parse(r.args_json) as Record<string, unknown>)
          : ((r.args_json ?? {}) as Record<string, unknown>),
      summary: String(r.summary),
      status: r.status as PendingApprovalRecord["status"],
      createdAt: String(r.created_at),
      result:
        typeof r.result_json === "string"
          ? JSON.parse(r.result_json)
          : r.result_json ?? undefined,
    };
    this.records.set(approvalId, record);
    return record;
  }

  /**
   * 原子抢占待处理的审批单（防跨用户越权确认 + 防双击并发重复写库 + TTL 过期拦截）
   */
  async claimPending(approvalId: string, callerUserId: string): Promise<ClaimApprovalResult> {
    if (this.executingLocks.has(approvalId)) {
      return { ok: false, reason: "in_progress" };
    }

    const record = await this.get(approvalId);
    if (!record) {
      return { ok: false, reason: "not_found" };
    }
    if (record.userId !== callerUserId) {
      return { ok: false, reason: "forbidden" };
    }
    if (record.status === "expired") {
      return { ok: false, reason: "expired" };
    }
    if (record.status !== "pending") {
      return { ok: false, reason: "already_resolved" };
    }
    if (this.isExpired(record.createdAt)) {
      record.status = "expired";
      if (isDbReady()) {
        await dbExecute(
          `UPDATE tool_approvals SET status = 'expired' WHERE approval_id = ? AND status = 'pending'`,
          [approvalId]
        );
      }
      return { ok: false, reason: "expired" };
    }

    this.executingLocks.add(approvalId);
    return { ok: true, record };
  }

  releaseLock(approvalId: string): void {
    this.executingLocks.delete(approvalId);
  }

  async resolve(
    approvalId: string,
    status: "approved" | "rejected",
    result?: unknown
  ): Promise<PendingApprovalRecord | undefined> {
    try {
      const record = await this.get(approvalId);
      if (!record) return undefined;

      if (isDbReady()) {
        const updateRes = await dbExecute(
          `UPDATE tool_approvals SET status = ?, result_json = ? WHERE approval_id = ? AND status = 'pending'`,
          [status, result !== undefined ? JSON.stringify(result) : null, approvalId]
        );
        if (updateRes.affectedRows === 0) {
          return undefined;
        }
      }

      record.status = status;
      record.result = result;
      return record;
    } finally {
      this.executingLocks.delete(approvalId);
    }
  }
}

export const approvalStore = new ApprovalStore();
