import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 基于当前模块真实路径定位仓库根目录与 server 目录下的 .env，消除对 process.cwd() 的依赖
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const EnvSchema = z.object({
  PORT: z.coerce.number().default(3001),
  API_AUTH_TOKEN: z.string().default(""),
  LLM_BASE_URL: z.string().url().default("https://dashscope.aliyuncs.com/compatible-mode/v1"),
  LLM_API_KEY: z.string().default(""),
  LLM_MODEL: z.string().default("qwen-plus"),
  EMBEDDING_MODEL: z.string().default("text-embedding-v3"),
  MYSQL_HOST: z.string().default("127.0.0.1"),
  MYSQL_PORT: z.coerce.number().default(3306),
  MYSQL_USER: z.string().default("root"),
  MYSQL_PASSWORD: z.string().default(""),
  MYSQL_DATABASE: z.string().default("smart_community_agent"),
  QDRANT_URL: z.string().url().default("http://127.0.0.1:6333"),
  QDRANT_COLLECTION: z.string().default("community_policy_chunks"),
  EMBEDDING_DIM: z.coerce.number().int().default(1024),
  RAG_TOP_K_CHILD: z.coerce.number().int().min(1).max(30).default(8),
  RAG_TOP_M_PARENT: z.coerce.number().int().min(1).max(10).default(3),
  USE_MOCK_STORAGE: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(15).default(6),
  AGENT_STEP_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(20000),
  APPROVAL_TTL_MS: z.coerce.number().int().min(60000).default(15 * 60 * 1000),
});

export const config = EnvSchema.parse(process.env);
