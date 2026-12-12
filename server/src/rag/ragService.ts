import { config } from "../config.js";
import { communityRepo, type RagParentChunk } from "../db/communityRepo.js";
import { embedQuery } from "./embedding.js";
import { isQdrantAvailable, searchQdrantPoints } from "./qdrantClient.js";

export interface RagSourceItem {
  index: number;
  parentId: number;
  docTitle: string;
  sectionTitle?: string;
  snippet: string;
  score?: number;
}

export interface RagRetrievalResult {
  mode: "qdrant_parent_child" | "lexical_fallback";
  contextText: string;
  sources: RagSourceItem[];
}

/**
 * 父子分块 RAG 核心检索引擎：
 * 1. Qdrant + API Key 可用时：Query 向量化 → Qdrant 召回 Top-K 子块 → 按 parent_id 回查 MySQL 父块并去重取 Top-M
 * 2. 本地未启动 Qdrant 时：自动降级为父块 N-gram 词法相似度打分，保证完整流程可演示
 */
export async function retrieveParentChildContext(params: {
  query: string;
  category?: string;
  topKChild?: number;
  topMParent?: number;
}): Promise<RagRetrievalResult> {
  const topK = params.topKChild ?? config.RAG_TOP_K_CHILD;
  const topM = params.topMParent ?? config.RAG_TOP_M_PARENT;

  const canUseVector = Boolean(config.LLM_API_KEY) && (await isQdrantAvailable());

  if (canUseVector) {
    try {
      const queryVec = await embedQuery(params.query);
      const hits = await searchQdrantPoints({
        vector: queryVec,
        limit: topK,
        category: params.category,
      });

      if (hits.length > 0) {
        // 按子块最高得分记录有序去重的 parent_id
        const parentScoreMap = new Map<number, number>();
        const orderedParentIds: number[] = [];

        for (const hit of hits) {
          const pid = Number(hit.payload?.parent_id);
          if (!pid || Number.isNaN(pid)) continue;
          if (!parentScoreMap.has(pid)) {
            parentScoreMap.set(pid, hit.score);
            orderedParentIds.push(pid);
          }
          if (orderedParentIds.length >= topM) break;
        }

        const parents = await communityRepo.getParentChunksByIds(orderedParentIds);
        const parentById = new Map(parents.map((p) => [p.id, p]));
        const selected = orderedParentIds
          .map((id) => parentById.get(id))
          .filter((p): p is RagParentChunk => Boolean(p));

        if (selected.length > 0) {
          return formatRetrievalOutput("qdrant_parent_child", selected, parentScoreMap);
        }
      }
    } catch (err) {
      console.warn(
        `[rag] 向量检索失败，自动降级词法检索: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 词法 N-gram 降级检索
  const allParents = await communityRepo.listAllParentChunks(params.category);
  const scored = allParents
    .map((chunk) => ({
      chunk,
      score: computeLexicalScore(params.query, `${chunk.docTitle} ${chunk.category} ${chunk.sectionTitle} ${chunk.content}`),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topM);

  const scoreMap = new Map<number, number>(scored.map((s) => [s.chunk.id, Number(s.score.toFixed(4))]));
  const selected = scored.filter((s) => s.score > 0).map((s) => s.chunk);
  const finalChunks = selected.length > 0 ? selected : allParents.slice(0, 1);

  return formatRetrievalOutput("lexical_fallback", finalChunks, scoreMap);
}

function formatRetrievalOutput(
  mode: RagRetrievalResult["mode"],
  chunks: RagParentChunk[],
  scoreMap: Map<number, number>
): RagRetrievalResult {
  const sources: RagSourceItem[] = chunks.map((chunk, i) => ({
    index: i + 1,
    parentId: chunk.id,
    docTitle: chunk.docTitle,
    sectionTitle: chunk.sectionTitle,
    snippet: chunk.content.slice(0, 120) + (chunk.content.length > 120 ? "..." : ""),
    score: scoreMap.get(chunk.id),
  }));

  const contextText = chunks
    .map((c, i) => `[${i + 1}] ${c.docTitle}（${c.sectionTitle}）：${c.content}`)
    .join("\n\n");

  return { mode, contextText, sources };
}

function computeLexicalScore(query: string, text: string): number {
  const cleanQ = query.replace(/[\s，。？！、,.?!()（）《》]/g, "").toLowerCase();
  const cleanT = text.toLowerCase();
  if (!cleanQ) return 0;

  // 提取中文 2-gram 与英文词进行覆盖率打分
  const grams = new Set<string>();
  for (let i = 0; i < cleanQ.length - 1; i++) {
    grams.add(cleanQ.slice(i, i + 2));
  }
  if (grams.size === 0) return cleanT.includes(cleanQ) ? 1 : 0;

  let hits = 0;
  for (const g of grams) {
    if (cleanT.includes(g)) hits++;
  }
  return hits / grams.size;
}
