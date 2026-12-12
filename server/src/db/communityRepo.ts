import crypto from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { loadPolicySectionsFromDisk } from "../rag/markdownParser.js";
import { dbExecute, dbQuery, isDbReady } from "./mysql.js";

export interface BillItem {
  billingMonth: string;
  feeType: string;
  amount: number;
  status: "unpaid" | "paid" | "overdue";
  dueDate: string;
}

export interface AnnouncementItem {
  id: number;
  title: string;
  category: string;
  summary: string;
  publishedAt: string;
}

export interface RepairOrderItem {
  orderNo: string;
  userId: string;
  category: string;
  location: string;
  description: string;
  urgency: "normal" | "urgent";
  status: "pending" | "processing" | "replied" | "closed";
  createdAt: string;
}

export interface ComplaintItem {
  complaintNo: string;
  userId: string;
  category: string;
  content: string;
  status: "pending" | "processing" | "replied" | "closed";
  reply?: string | null;
  createdAt: string;
}

export interface RagParentChunk {
  id: number;
  docTitle: string;
  category: string;
  sectionTitle: string;
  content: string;
  sourceFile?: string | null;
}

/**
 * 格式化本地时区时间戳（避免 toISOString() UTC 导致比北京时间慢 8 小时）
 */
function formatLocalDateTime(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function generateUniqueNo(prefix: "RP" | "CP"): string {
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `${prefix}${Date.now()}${rand}`;
}

// ==================== 内存降级数据（未启 MySQL 时立即可演示） ====================

const fallbackBills: Array<BillItem & { userId: string }> = [
  { userId: "u_1001", billingMonth: "2026-11", feeType: "物业费", amount: 268.5, status: "paid", dueDate: "2026-11-30" },
  { userId: "u_1001", billingMonth: "2026-12", feeType: "物业费", amount: 268.5, status: "unpaid", dueDate: "2026-12-31" },
  { userId: "u_1001", billingMonth: "2026-12", feeType: "车位费", amount: 300.0, status: "unpaid", dueDate: "2026-12-31" },
];

const fallbackAnnouncements: AnnouncementItem[] = [
  {
    id: 1,
    title: "关于3栋二次供水管道清洗停水通知",
    category: "停水停电",
    summary: "因小区3栋二次供水蓄水池定期清洗消毒，将于2026年12月15日（周二）09:00-16:00暂停供水，请各位业主提前储水。",
    publishedAt: "2026-12-10 09:00:00",
  },
  {
    id: 2,
    title: "2026年冬季地库充电桩安全管理通知",
    category: "安全提示",
    summary: "严禁电动自行车进入电梯及楼道停放充电，地库B区新增20个智能充电位已正式投入使用。",
    publishedAt: "2026-12-08 14:30:00",
  },
];

const fallbackRepairs: RepairOrderItem[] = [
  {
    orderNo: "RP20261209001",
    userId: "u_1001",
    category: "门禁",
    location: "3栋2单元一楼大厅",
    description: "单元门刷卡感应偶发失灵",
    urgency: "normal",
    status: "processing",
    createdAt: "2026-12-09 18:20:00",
  },
];

const fallbackComplaints: ComplaintItem[] = [];

function buildInitialFallbackParentChunks(): RagParentChunk[] {
  const fromDisk = loadPolicySectionsFromDisk();
  if (fromDisk.length > 0) {
    return fromDisk.map((sec, idx) => ({
      id: idx + 1,
      docTitle: sec.docTitle,
      category: sec.category,
      sectionTitle: sec.sectionTitle,
      content: sec.content,
      sourceFile: sec.sourceFile,
    }));
  }
  return [
    {
      id: 1,
      docTitle: "《智慧社区装饰装修管理办法》",
      category: "装修管理",
      sectionTitle: "第三条 施工时间规定",
      content:
        "为保障全体业主正常休息，小区内产生噪声的装饰装修施工时间严格限定为：工作日（周一至周五）上午 08:30-12:00、下午 14:00-18:00。周末及国家法定节假日全天禁止进行敲打、电钻等产生噪音的施工作业，仅允许进行无噪音的刷漆、贴壁纸等静音工序。违规施工经劝阻无效的，物业将暂扣施工出入证并上报城管执法部门。",
      sourceFile: "data/policies/decoration_rules.md",
    },
  ];
}

const fallbackParentChunks: RagParentChunk[] = buildInitialFallbackParentChunks();

// ==================== 统一仓储方法（MySQL 优先 + 内存兜底） ====================

export const communityRepo = {
  async queryBills(params: {
    userId: string;
    billingMonth?: string;
    status?: "unpaid" | "paid" | "overdue";
  }): Promise<BillItem[]> {
    if (isDbReady()) {
      const conditions = ["user_id = ?"];
      const values: unknown[] = [params.userId];
      if (params.billingMonth) {
        conditions.push("billing_month = ?");
        values.push(params.billingMonth);
      }
      if (params.status) {
        conditions.push("status = ?");
        values.push(params.status);
      }
      const rows = await dbQuery<RowDataPacket[]>(
        `SELECT billing_month, fee_type, amount, status, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date
         FROM property_bills WHERE ${conditions.join(" AND ")} ORDER BY billing_month DESC, id ASC`,
        values
      );
      return rows.map((r) => ({
        billingMonth: String(r.billing_month),
        feeType: String(r.fee_type),
        amount: Number(r.amount),
        status: r.status as BillItem["status"],
        dueDate: String(r.due_date),
      }));
    }

    return fallbackBills
      .filter((b) => {
        if (b.userId !== params.userId) return false;
        if (params.billingMonth && b.billingMonth !== params.billingMonth) return false;
        if (params.status && b.status !== params.status) return false;
        return true;
      })
      .map(({ userId: _u, ...rest }) => rest);
  },

  async queryAnnouncements(params: {
    category?: string;
    keyword?: string;
    limit?: number;
  }): Promise<AnnouncementItem[]> {
    const limit = params.limit ?? 10;
    if (isDbReady()) {
      const conditions: string[] = [];
      const values: unknown[] = [];
      if (params.category) {
        conditions.push("category LIKE ?");
        values.push(`%${params.category}%`);
      }
      if (params.keyword) {
        conditions.push("(title LIKE ? OR content LIKE ?)");
        values.push(`%${params.keyword}%`, `%${params.keyword}%`);
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const rows = await dbQuery<RowDataPacket[]>(
        `SELECT id, title, category, LEFT(content, 120) AS summary,
                DATE_FORMAT(published_at, '%Y-%m-%d %H:%i:%s') AS published_at
         FROM announcements ${whereClause} ORDER BY published_at DESC LIMIT ?`,
        [...values, limit]
      );
      return rows.map((r) => ({
        id: Number(r.id),
        title: String(r.title),
        category: String(r.category),
        summary: String(r.summary),
        publishedAt: String(r.published_at),
      }));
    }

    return fallbackAnnouncements
      .filter((a) => {
        if (params.category && !a.category.includes(params.category)) return false;
        if (params.keyword && !a.title.includes(params.keyword) && !a.summary.includes(params.keyword)) {
          return false;
        }
        return true;
      })
      .slice(0, limit);
  },

  async queryRepairOrders(params: {
    userId: string;
    status?: "pending" | "processing" | "replied" | "closed";
  }): Promise<RepairOrderItem[]> {
    if (isDbReady()) {
      const conditions = ["user_id = ?"];
      const values: unknown[] = [params.userId];
      if (params.status) {
        conditions.push("status = ?");
        values.push(params.status);
      }
      const rows = await dbQuery<RowDataPacket[]>(
        `SELECT order_no, user_id, category, location, description, urgency, status,
                DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
         FROM repair_orders WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC LIMIT 20`,
        values
      );
      return rows.map((r) => ({
        orderNo: String(r.order_no),
        userId: String(r.user_id),
        category: String(r.category),
        location: String(r.location),
        description: String(r.description),
        urgency: r.urgency as RepairOrderItem["urgency"],
        status: r.status as RepairOrderItem["status"],
        createdAt: String(r.created_at),
      }));
    }

    return fallbackRepairs.filter((r) => {
      if (r.userId !== params.userId) return false;
      if (params.status && r.status !== params.status) return false;
      return true;
    });
  },

  async createRepairOrder(input: {
    userId: string;
    category: string;
    location: string;
    description: string;
    urgency: "normal" | "urgent";
  }): Promise<RepairOrderItem> {
    const orderNo = generateUniqueNo("RP");
    const createdAt = formatLocalDateTime();

    if (isDbReady()) {
      await dbExecute(
        `INSERT INTO repair_orders (order_no, user_id, category, location, description, urgency, status)
         VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
        [orderNo, input.userId, input.category, input.location, input.description, input.urgency]
      );
    } else {
      fallbackRepairs.unshift({
        orderNo,
        userId: input.userId,
        category: input.category,
        location: input.location,
        description: input.description,
        urgency: input.urgency,
        status: "pending",
        createdAt,
      });
    }

    return {
      orderNo,
      userId: input.userId,
      category: input.category,
      location: input.location,
      description: input.description,
      urgency: input.urgency,
      status: "pending",
      createdAt,
    };
  },

  async createComplaint(input: {
    userId: string;
    category: string;
    content: string;
  }): Promise<ComplaintItem> {
    const complaintNo = generateUniqueNo("CP");
    const createdAt = formatLocalDateTime();

    if (isDbReady()) {
      await dbExecute(
        `INSERT INTO complaints (complaint_no, user_id, category, content, status)
         VALUES (?, ?, ?, ?, 'pending')`,
        [complaintNo, input.userId, input.category, input.content]
      );
    } else {
      fallbackComplaints.unshift({
        complaintNo,
        userId: input.userId,
        category: input.category,
        content: input.content,
        status: "pending",
        createdAt,
      });
    }

    return {
      complaintNo,
      userId: input.userId,
      category: input.category,
      content: input.content,
      status: "pending",
      createdAt,
    };
  },

  async clearAllParentChunks(): Promise<void> {
    if (isDbReady()) {
      await dbExecute(`DELETE FROM rag_parent_chunks`);
      return;
    }
    fallbackParentChunks.length = 0;
  },

  async insertParentChunk(chunk: Omit<RagParentChunk, "id">): Promise<number> {
    if (isDbReady()) {
      const res = await dbExecute(
        `INSERT INTO rag_parent_chunks (doc_title, category, section_title, content, source_file)
         VALUES (?, ?, ?, ?, ?)`,
        [chunk.docTitle, chunk.category, chunk.sectionTitle, chunk.content, chunk.sourceFile ?? null]
      );
      return Number(res.insertId);
    }
    const nextId = fallbackParentChunks.reduce((max, c) => Math.max(max, c.id), 0) + 1;
    fallbackParentChunks.push({ id: nextId, ...chunk });
    return nextId;
  },

  async getParentChunksByIds(ids: number[]): Promise<RagParentChunk[]> {
    if (ids.length === 0) return [];
    if (isDbReady()) {
      const placeholders = ids.map(() => "?").join(",");
      const rows = await dbQuery<RowDataPacket[]>(
        `SELECT id, doc_title, category, section_title, content, source_file
         FROM rag_parent_chunks WHERE id IN (${placeholders})`,
        ids
      );
      return rows.map((r) => ({
        id: Number(r.id),
        docTitle: String(r.doc_title),
        category: String(r.category),
        sectionTitle: String(r.section_title ?? ""),
        content: String(r.content),
        sourceFile: r.source_file ? String(r.source_file) : null,
      }));
    }
    const idSet = new Set(ids);
    return fallbackParentChunks.filter((c) => idSet.has(c.id));
  },

  async listAllParentChunks(category?: string): Promise<RagParentChunk[]> {
    if (isDbReady()) {
      const sql = category
        ? `SELECT id, doc_title, category, section_title, content, source_file FROM rag_parent_chunks WHERE category = ? ORDER BY id ASC`
        : `SELECT id, doc_title, category, section_title, content, source_file FROM rag_parent_chunks ORDER BY id ASC`;
      const rows = await dbQuery<RowDataPacket[]>(sql, category ? [category] : []);
      if (rows.length > 0) {
        return rows.map((r) => ({
          id: Number(r.id),
          docTitle: String(r.doc_title),
          category: String(r.category),
          sectionTitle: String(r.section_title ?? ""),
          content: String(r.content),
          sourceFile: r.source_file ? String(r.source_file) : null,
        }));
      }
    }
    return category
      ? fallbackParentChunks.filter((c) => c.category === category)
      : [...fallbackParentChunks];
  },
};
