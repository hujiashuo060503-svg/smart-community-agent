import cors from "cors";
import express from "express";
import { config } from "./config.js";
import { initDatabase, isDbReady } from "./db/mysql.js";
import { isQdrantAvailable } from "./rag/qdrantClient.js";
import { chatRouter } from "./routes/chatRoutes.js";

const app = express();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", async (_req, res) => {
  const qdrantReady = await isQdrantAvailable();
  res.json({
    code: 0,
    message: "ok",
    data: {
      service: "smart-community-agent",
      model: config.LLM_MODEL,
      maxSteps: config.AGENT_MAX_STEPS,
      storage: {
        mysql: isDbReady() ? "connected" : "memory_fallback",
        qdrant: qdrantReady ? "connected" : "lexical_fallback",
      },
    },
  });
});

app.use("/api", chatRouter);

async function bootstrap() {
  await initDatabase();
  const qdrantOk = await isQdrantAvailable();
  console.log(`[rag] Qdrant 状态: ${qdrantOk ? "已连接" : "未连接（自动降级词法检索）"}`);

  app.listen(config.PORT, () => {
    console.log(`[smart-community-agent] listening on http://127.0.0.1:${config.PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error("[bootstrap] 启动失败:", err);
  process.exit(1);
});
