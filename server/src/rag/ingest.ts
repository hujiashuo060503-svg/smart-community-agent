import fs from "node:fs";
import { config } from "../config.js";
import { communityRepo } from "../db/communityRepo.js";
import { initDatabase } from "../db/mysql.js";
import { embedTexts } from "./embedding.js";
import {
  POLICIES_DIR,
  loadPolicySectionsFromDisk,
  splitToChildChunks,
} from "./markdownParser.js";
import {
  isQdrantAvailable,
  recreateQdrantCollection,
  upsertQdrantPoints,
  type QdrantPoint,
} from "./qdrantClient.js";

async function main() {
  console.log("[ingest] 开始执行幂等父子分块文档入库...");
  await initDatabase();

  if (!fs.existsSync(POLICIES_DIR)) {
    throw new Error(`未找到政策文档目录: ${POLICIES_DIR}`);
  }

  const allSections = loadPolicySectionsFromDisk();
  console.log(`[ingest] 共解析出 ${allSections.length} 个父块，正在清理旧快照以保证幂等性...`);

  // 幂等清理旧父块与旧向量集合，防止重复运行导致父块膨胀与 parent_id 错位
  await communityRepo.clearAllParentChunks();

  const qdrantOk = await isQdrantAvailable();
  if (qdrantOk && config.LLM_API_KEY) {
    await recreateQdrantCollection(config.EMBEDDING_DIM);
  } else {
    console.warn("[ingest] 未检测到 Qdrant 或 LLM_API_KEY，本次仅执行父块入库与切片统计（跳过向量写入）");
  }

  let pointId = 1;
  let totalChildren = 0;

  for (const sec of allSections) {
    const parentId = await communityRepo.insertParentChunk({
      docTitle: sec.docTitle,
      category: sec.category,
      sectionTitle: sec.sectionTitle,
      content: sec.content,
      sourceFile: sec.sourceFile,
    });

    const childTexts = splitToChildChunks(sec.content, 180, 40);
    totalChildren += childTexts.length;

    if (qdrantOk && config.LLM_API_KEY) {
      const vectors = await embedTexts(
        childTexts.map((c) => `${sec.docTitle} ${sec.sectionTitle} ${c}`)
      );
      const points: QdrantPoint[] = childTexts.map((childText, idx) => ({
        id: pointId++,
        vector: vectors[idx] ?? [],
        payload: {
          parent_id: parentId,
          doc_title: sec.docTitle,
          category: sec.category,
          section_title: sec.sectionTitle,
          child_text: childText,
        },
      }));
      await upsertQdrantPoints(points);
    }
  }

  console.log(
    `[ingest] 幂等入库完成：父块 ${allSections.length} 条，子块 ${totalChildren} 条（Qdrant 向量化: ${
      qdrantOk && config.LLM_API_KEY ? "已重建并写入" : "已跳过"
    }）`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("[ingest] 入库失败:", err);
  process.exit(1);
});
