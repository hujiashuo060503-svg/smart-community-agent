import { config } from "../config.js";
import { getLLMClient } from "../core/llm.js";

/**
 * 调用 OpenAI 兼容 Embedding 接口（默认阿里云百炼 text-embedding-v3）
 */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const client = getLLMClient();
  const res = await client.embeddings.create({
    model: config.EMBEDDING_MODEL,
    input: texts,
    dimensions: config.EMBEDDING_DIM,
  });
  return res.data.map((item) => item.embedding);
}

export async function embedQuery(text: string): Promise<number[]> {
  const [vec] = await embedTexts([text]);
  if (!vec) throw new Error("EMBEDDING_EMPTY_RESULT");
  return vec;
}
