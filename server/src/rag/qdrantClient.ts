import { config } from "../config.js";

export interface QdrantPoint {
  id: number;
  vector: number[];
  payload: {
    parent_id: number;
    doc_title: string;
    category: string;
    section_title: string;
    child_text: string;
  };
}

export interface QdrantHit {
  id: number;
  score: number;
  payload: QdrantPoint["payload"];
}

export async function isQdrantAvailable(): Promise<boolean> {
  if (config.USE_MOCK_STORAGE) return false;
  try {
    const res = await fetch(`${config.QDRANT_URL}/healthz`, {
      signal: AbortSignal.timeout(2000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function ensureQdrantCollection(dim = config.EMBEDDING_DIM): Promise<void> {
  const url = `${config.QDRANT_URL}/collections/${config.QDRANT_COLLECTION}`;
  const check = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (check.ok) return;

  const create = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      vectors: {
        size: dim,
        distance: "Cosine",
      },
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!create.ok) {
    throw new Error(`创建 Qdrant 集合失败: ${create.status} ${await create.text()}`);
  }
}

/**
 * 幂等重建 Qdrant 集合：在全量重入库前清理历史残留的高位 pointId 与失效 parent_id 映射
 */
export async function recreateQdrantCollection(dim = config.EMBEDDING_DIM): Promise<void> {
  const url = `${config.QDRANT_URL}/collections/${config.QDRANT_COLLECTION}`;
  await fetch(url, {
    method: "DELETE",
    signal: AbortSignal.timeout(6000),
  }).catch(() => {});
  await ensureQdrantCollection(dim);
}

export async function upsertQdrantPoints(points: QdrantPoint[]): Promise<void> {
  if (points.length === 0) return;
  const url = `${config.QDRANT_URL}/collections/${config.QDRANT_COLLECTION}/points?wait=true`;
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ points }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`写入 Qdrant 向量失败: ${res.status} ${await res.text()}`);
  }
}

export async function searchQdrantPoints(params: {
  vector: number[];
  limit: number;
  category?: string;
}): Promise<QdrantHit[]> {
  const url = `${config.QDRANT_URL}/collections/${config.QDRANT_COLLECTION}/points/search`;
  const body: Record<string, unknown> = {
    vector: params.vector,
    limit: params.limit,
    with_payload: true,
  };

  if (params.category) {
    body.filter = {
      must: [{ key: "category", match: { value: params.category } }],
    };
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    throw new Error(`Qdrant 检索失败: ${res.status} ${await res.text()}`);
  }

  const json = (await res.json()) as { result?: QdrantHit[] };
  return json.result ?? [];
}
