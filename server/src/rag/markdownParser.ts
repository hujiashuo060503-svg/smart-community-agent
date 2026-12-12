import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const POLICIES_DIR = path.resolve(__dirname, "../../../data/policies");
const REPO_ROOT = path.resolve(__dirname, "../../..");

export interface ParsedPolicySection {
  docTitle: string;
  category: string;
  sectionTitle: string;
  content: string;
  sourceFile: string;
}

/**
 * 按 Markdown 二级标题切分父块（保留完整条款上下文）
 */
export function parseMarkdownToParentSections(filePath: string): ParsedPolicySection[] {
  const raw = fs.readFileSync(filePath, "utf-8");
  const lines = raw.split(/\r?\n/);

  let docTitle = path.basename(filePath, ".md");
  let category = "社区制度";
  const sections: ParsedPolicySection[] = [];

  let currentHeading = "总则";
  let buffer: string[] = [];

  const flush = () => {
    const content = buffer.join("\n").trim();
    if (content.length >= 20) {
      sections.push({
        docTitle,
        category,
        sectionTitle: currentHeading,
        content,
        sourceFile: path.relative(REPO_ROOT, filePath).replace(/\\/g, "/"),
      });
    }
    buffer = [];
  };

  for (const line of lines) {
    if (line.startsWith("# ")) {
      docTitle = line.replace(/^#\s+/, "").trim();
    } else if (line.startsWith("> 分类：")) {
      category = line.replace(/^>\s*分类：/, "").trim();
    } else if (line.startsWith("## ")) {
      flush();
      currentHeading = line.replace(/^##\s+/, "").trim();
    } else {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

/**
 * 将父块滑窗切分为高召回子块（默认 180 字，重叠 40 字）
 */
export function splitToChildChunks(text: string, chunkSize = 180, overlap = 40): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= chunkSize) return [normalized];

  const chunks: string[] = [];
  let start = 0;
  while (start < normalized.length) {
    const end = Math.min(normalized.length, start + chunkSize);
    chunks.push(normalized.slice(start, end));
    if (end >= normalized.length) break;
    start = end - overlap;
  }
  return chunks;
}

/**
 * 从磁盘 data/policies 同步加载全部政策父块（同时供 ingest 入库与无 MySQL 降级检索复用）
 */
export function loadPolicySectionsFromDisk(): ParsedPolicySection[] {
  if (!fs.existsSync(POLICIES_DIR)) return [];
  const files = fs
    .readdirSync(POLICIES_DIR)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => path.join(POLICIES_DIR, f));
  return files.flatMap(parseMarkdownToParentSections);
}
