import type { RowDataPacket } from "mysql2/promise";
import { dbExecute, dbQuery, isDbReady } from "../db/mysql.js";

export interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string;
}

export interface EntityRecord {
  intent: string;
  entities: Record<string, string>;
  createdAt: string;
}

export interface SessionMemorySnapshot {
  sessionId: string;
  userId: string;
  summary: string | null;
  shortTermMessages: ChatMessage[];
  userProfile: Record<string, string>;
  recentEntities: EntityRecord[];
  persistedToMySQL: boolean;
}

/**
 * 按 userId + sessionId 严格复合隔离的三层记忆管理器：
 * 1. 短期对话记忆（shortTermMessages）+ 滑窗溢出滚动摘要（summary）
 * 2. 任务结构化实体记忆（recentEntities：楼栋房号、账期、新建工单号等）
 * 3. 跨会话长期用户偏好画像（userProfile：方便上门时间、首选联系方式等）
 */
export class MultiSessionMemory {
  private readonly shortTermLimit: number;
  private readonly sessionMessages = new Map<string, ChatMessage[]>();
  private readonly sessionSummaries = new Map<string, string>();
  private readonly userProfiles = new Map<string, Record<string, string>>();
  private readonly sessionEntities = new Map<string, EntityRecord[]>();
  private readonly hydratedSessionKeys = new Set<string>();
  private readonly hydratedUsers = new Set<string>();
  private readonly resolvedDbSessionIds = new Map<string, string>();

  constructor(shortTermLimit = 10) {
    this.shortTermLimit = shortTermLimit;
  }

  private compositeKey(userId: string, sessionId: string): string {
    return `${userId}::${sessionId}`;
  }

  /**
   * 解析并校验数据库中的 session_id 归属权：
   * - 若默认会话 "sess_default" 已被另一业主占用，则自动派生隔离键 "${userId}__sess_default" 防止串号
   * - 若指定显式 sessionId 属于另一业主，则抛出 SESSION_FORBIDDEN 拒绝越权访问
   */
  private async resolveDbSessionId(userId: string, sessionId: string): Promise<string> {
    const cKey = this.compositeKey(userId, sessionId);
    const cached = this.resolvedDbSessionIds.get(cKey);
    if (cached) return cached;

    if (!isDbReady()) {
      this.resolvedDbSessionIds.set(cKey, sessionId);
      return sessionId;
    }

    const rows = await dbQuery<RowDataPacket[]>(
      `SELECT user_id, summary FROM chat_sessions WHERE session_id = ? LIMIT 1`,
      [sessionId]
    );
    const existing = rows[0];
    if (existing && String(existing.user_id) !== userId) {
      if (sessionId === "sess_default") {
        const scopedId = `${userId}__sess_default`;
        this.resolvedDbSessionIds.set(cKey, scopedId);
        return scopedId;
      }
      const err = new Error("无权访问或修改其他业主的会话记忆");
      (err as Error & { code?: string }).code = "SESSION_FORBIDDEN";
      throw err;
    }

    if (existing?.summary) {
      this.sessionSummaries.set(cKey, String(existing.summary));
    }
    this.resolvedDbSessionIds.set(cKey, sessionId);
    return sessionId;
  }

  private async ensureHydrated(userId: string, sessionId: string): Promise<string> {
    const cKey = this.compositeKey(userId, sessionId);
    const dbSessionId = await this.resolveDbSessionId(userId, sessionId);

    if (!isDbReady()) return dbSessionId;

    if (!this.hydratedSessionKeys.has(cKey)) {
      const sessRows = await dbQuery<RowDataPacket[]>(
        `SELECT summary FROM chat_sessions WHERE session_id = ? AND user_id = ? LIMIT 1`,
        [dbSessionId, userId]
      );
      if (sessRows[0]?.summary) {
        this.sessionSummaries.set(cKey, String(sessRows[0].summary));
      }

      const rows = await dbQuery<RowDataPacket[]>(
        `SELECT role, content, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
         FROM short_term_messages WHERE session_id = ? ORDER BY id DESC LIMIT ?`,
        [dbSessionId, this.shortTermLimit]
      );
      this.sessionMessages.set(
        cKey,
        rows.reverse().map((r) => ({
          role: r.role as ChatMessage["role"],
          content: String(r.content),
          createdAt: String(r.created_at),
        }))
      );

      const entityRows = await dbQuery<RowDataPacket[]>(
        `SELECT intent_type, entities_json, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
         FROM entity_history WHERE session_id = ? AND user_id = ? ORDER BY id DESC LIMIT 20`,
        [dbSessionId, userId]
      );
      this.sessionEntities.set(
        cKey,
        entityRows.reverse().map((r) => ({
          intent: String(r.intent_type),
          entities:
            typeof r.entities_json === "string"
              ? (JSON.parse(r.entities_json) as Record<string, string>)
              : ((r.entities_json ?? {}) as Record<string, string>),
          createdAt: String(r.created_at),
        }))
      );
      this.hydratedSessionKeys.add(cKey);
    }

    if (!this.hydratedUsers.has(userId)) {
      const profileRows = await dbQuery<RowDataPacket[]>(
        `SELECT profile_key, profile_value FROM user_profiles WHERE user_id = ?`,
        [userId]
      );
      const map: Record<string, string> = {};
      for (const row of profileRows) {
        map[String(row.profile_key)] = String(row.profile_value);
      }
      this.userProfiles.set(userId, map);
      this.hydratedUsers.add(userId);
    }

    return dbSessionId;
  }

  async addMessage(
    userId: string,
    sessionId: string,
    role: ChatMessage["role"],
    content: string
  ): Promise<void> {
    const dbSessionId = await this.ensureHydrated(userId, sessionId);
    const cKey = this.compositeKey(userId, sessionId);
    const list = this.sessionMessages.get(cKey) ?? [];
    list.push({ role, content, createdAt: new Date().toISOString() });

    let updatedSummary: string | null = null;
    if (list.length > this.shortTermLimit) {
      const evicted = list.splice(0, list.length - this.shortTermLimit);
      const evictedDigest = evicted
        .map((m) => `${m.role === "user" ? "业主" : "助手"}:${m.content.replace(/\s+/g, " ").slice(0, 60)}`)
        .join("；");
      const prev = this.sessionSummaries.get(cKey);
      updatedSummary = [prev, evictedDigest].filter(Boolean).join(" | ").slice(-480);
      this.sessionSummaries.set(cKey, updatedSummary);
    }
    this.sessionMessages.set(cKey, list);

    if (isDbReady()) {
      await dbExecute(
        `INSERT INTO chat_sessions (session_id, user_id, title, summary)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           summary = COALESCE(VALUES(summary), summary),
           updated_at = CURRENT_TIMESTAMP`,
        [dbSessionId, userId, role === "user" ? content.slice(0, 40) : "社区对话", updatedSummary]
      );
      await dbExecute(
        `INSERT INTO short_term_messages (session_id, role, content) VALUES (?, ?, ?)`,
        [dbSessionId, role, content]
      );
    }
  }

  async updateUserProfile(userId: string, patch: Record<string, string>): Promise<void> {
    const cleanPatch = Object.fromEntries(
      Object.entries(patch)
        .map(([k, v]) => [k.trim(), String(v ?? "").trim()] as const)
        .filter(([k, v]) => k.length > 0 && v.length > 0)
    );
    if (Object.keys(cleanPatch).length === 0) return;

    const current = this.userProfiles.get(userId) ?? {};
    this.userProfiles.set(userId, { ...current, ...cleanPatch });

    if (isDbReady()) {
      for (const [k, v] of Object.entries(cleanPatch)) {
        await dbExecute(
          `INSERT INTO user_profiles (user_id, profile_key, profile_value)
           VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE profile_value = VALUES(profile_value)`,
          [userId, k, v]
        );
      }
    }
  }

  async recordEntities(
    userId: string,
    sessionId: string,
    intent: string,
    entities: Record<string, string>
  ): Promise<void> {
    const cleanEntities = Object.fromEntries(
      Object.entries(entities)
        .map(([k, v]) => [k.trim(), String(v ?? "").trim()] as const)
        .filter(([k, v]) => k.length > 0 && v.length > 0)
    );
    if (Object.keys(cleanEntities).length === 0) return;

    const dbSessionId = await this.ensureHydrated(userId, sessionId);
    const cKey = this.compositeKey(userId, sessionId);
    const list = this.sessionEntities.get(cKey) ?? [];
    list.push({ intent, entities: cleanEntities, createdAt: new Date().toISOString() });
    if (list.length > 20) list.splice(0, list.length - 20);
    this.sessionEntities.set(cKey, list);

    if (isDbReady()) {
      await dbExecute(
        `INSERT INTO entity_history (session_id, user_id, intent_type, entities_json) VALUES (?, ?, ?, ?)`,
        [dbSessionId, userId, intent, JSON.stringify(cleanEntities)]
      );
    }
  }

  async getSnapshot(userId: string, sessionId: string): Promise<SessionMemorySnapshot> {
    await this.ensureHydrated(userId, sessionId);
    const cKey = this.compositeKey(userId, sessionId);
    return {
      sessionId,
      userId,
      summary: this.sessionSummaries.get(cKey) ?? null,
      shortTermMessages: [...(this.sessionMessages.get(cKey) ?? [])],
      userProfile: { ...(this.userProfiles.get(userId) ?? {}) },
      recentEntities: [...(this.sessionEntities.get(cKey) ?? [])].slice(-6),
      persistedToMySQL: isDbReady(),
    };
  }

  /**
   * 构建完整三层记忆上下文（长期画像 + 结构化任务实体 + 滚动摘要 + 近期对话）
   * 在写入当前轮用户消息前调用，可避免当前提问在 Prompt 中重复出现
   */
  async buildPromptContext(userId: string, sessionId: string): Promise<string> {
    const snap = await this.getSnapshot(userId, sessionId);

    const profileText =
      Object.keys(snap.userProfile).length > 0
        ? Object.entries(snap.userProfile)
            .map(([k, v]) => `- ${k}: ${v}`)
            .join("\n")
        : "暂无";

    const entityText =
      snap.recentEntities.length > 0
        ? snap.recentEntities
            .map(
              (item) =>
                `- [${item.intent}] ${Object.entries(item.entities)
                  .map(([k, v]) => `${k}=${v}`)
                  .join(", ")}`
            )
            .join("\n")
        : "暂无已提取实体";

    const summaryPart = snap.summary ? `\n\n【早期历史摘要】\n${snap.summary}` : "";

    const historyText =
      snap.shortTermMessages.length > 0
        ? snap.shortTermMessages.map((m) => `[${m.role}] ${m.content}`).join("\n")
        : "暂无历史对话";

    return `【长期用户偏好】\n${profileText}\n\n【近期任务关键实体】\n${entityText}${summaryPart}\n\n【近期历史对话】\n${historyText}`;
  }

  async clearSession(userId: string, sessionId: string): Promise<void> {
    const dbSessionId = await this.resolveDbSessionId(userId, sessionId);
    const cKey = this.compositeKey(userId, sessionId);
    this.sessionMessages.delete(cKey);
    this.sessionEntities.delete(cKey);
    this.sessionSummaries.delete(cKey);
    this.hydratedSessionKeys.delete(cKey);

    if (isDbReady()) {
      await dbExecute(`DELETE FROM short_term_messages WHERE session_id = ?`, [dbSessionId]);
      await dbExecute(`DELETE FROM entity_history WHERE session_id = ? AND user_id = ?`, [
        dbSessionId,
        userId,
      ]);
      await dbExecute(`DELETE FROM chat_sessions WHERE session_id = ? AND user_id = ?`, [
        dbSessionId,
        userId,
      ]);
    }
  }
}

export const memoryStore = new MultiSessionMemory(10);
