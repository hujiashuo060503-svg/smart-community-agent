# 「智居 Copilot」智慧社区 Multi-Agent 政策问答与工单平台

面向智慧社区物业服务场景的多智能体（Multi-Agent）全栈应用，采用 **Vue 3 + TypeScript + Node.js (Express) + MySQL + Qdrant + Zod + MCP SDK** 架构。完整落地**启发式意图编排与 DAG 并发调度、原生 ReAct 循环、父子分块 RAG 与引用溯源、三层隔离记忆、写操作 HITL 安全审批护栏**以及**自动化评测驱动调优闭环**。

---

## 系统架构

```text
Vue 3 + TypeScript 前端（POST-SSE 流式对话 / 步骤时间线 / 多审批卡 HITL / 引用抽屉 / DOMParser 防 XSS）
   │  POST /api/chat/stream   (9 类自定义 SSE 事件流)
   │  POST /api/chat/approve  (写操作人工审批续跑 + 归属/TTL/原子防重放)
   │  GET  /api/memory/:sid   (刷新历史恢复与会话管理)
   ▼
Express + TypeScript API (:3001)
   │
   ▼
Orchestrator 编排引擎 (server/src/core/orchestrator.ts)
   ├─ 0. 规则短路：高频问候语直接响应（4–52ms，零 LLM Token 消耗）
   ├─ 1. 三层记忆装载（userId::sessionId 复合隔离：短期滑窗 + 滚动摘要 + 实体记忆 + 偏好画像）
   ├─ 2. 意图与实体识别（Zod 强校验结构化输出）
   ├─ 3. 启发式路由：单意图直连子 Agent 跳过 Planner；多意图生成 Zod 校验 DAG 并按拓扑分层 Promise.all 并发执行
   └─ 4. 专业子 Agent 矩阵
         ├─ PolicyAgent  ──► 父子分块 RAG（Qdrant 180 字滑窗子块召回 → MySQL 父块回表去重 → [1][2] 溯源）
         ├─ ServiceAgent ──► 原生 ReAct 循环 + MCP 工单工具（查询自动执行，报修/投诉触发 HITL 审批拦截）
         └─ BillingAgent ──► 原生 ReAct 循环 + MCP 账单/公告工具（动态注入当前日期 + MySQL 查询）
```

> 更详细的 SSE 事件协议与编排设计说明见 [`docs/architecture.md`](./docs/architecture.md)。

---

## 核心架构与工程亮点

### 1. 启发式意图路由 + DAG 拓扑分层并发编排
- **三路分级调度**（`server/src/core/orchestrator.ts`）：高频问候规则短路零消耗（4–52ms）；简单单意图直连对应子 Agent 跳过 Planner 节省 1 次 LLM 调用；复合多意图进入 Planner 生成受 `Zod` 校验的 DAG 计划，按 `dependsOn` 拓扑分层并以 `Promise.all` 并发执行无依赖步骤。
- **跨意图上下文去污染**：先读取历史记忆上下文再追加当前用户消息，避免并发执行的子 Agent 相互误触发无关意图。

### 2. 原生 ReAct 循环、标准 MCP 服务与评测驱动调优
- **可控原生 ReAct 循环**（`server/src/core/reactLoop.ts`）：不依赖黑盒重型框架，支持 `maxSteps` 上限控制、尾步自动卸载 `tools` 强制收敛输出、单步超时熔断及 Zod 参数校验失败模型自纠错。
- **标准 MCP 协议封装**（`server/src/mcp/communityMcpServer.ts`）：基于 `@modelcontextprotocol/sdk` 实现标准 MCP Server，统一封装账单查询、停水停电公告查询、报修/投诉查询与工单提交工具（写工具内置 `confirmed` 二次确认防线）。
- **评测驱动调优实践**：20 题实测初期发现写操作 HITL 拦截率仅 25%（模型看到工具描述中的“执行前需用户确认”后改为口头追问而未触发工具调用）；通过重写工具描述与 `ServiceAgent` 系统提示词明确“由系统自动弹出审批卡片拦截”，并向 `BillingAgent` 动态注入当前日期，**HITL 拦截率由 25% 提升至 100%，综合通过率达 20/20（100%）**。

### 3. 父子分块 RAG + 幂等入库 + 离线全量降级
- **父子分块与引用溯源**（`server/src/rag/`）：离线按 Markdown 章节切分父块入 MySQL、按 180 字滑窗切分子块向量化入 Qdrant；检索时由子块精召回 → 父块回表去重获取完整上下文 → 输出 `[1][2]` 引用角标并在前端抽屉展示制度原文。
- **幂等入库与零依赖降级**：`npm run ingest` 重建集合并清理历史父块避免重复导入；未启动 Qdrant 或 MySQL 时，通过共享 Markdown 解析器动态加载全部 4 份物业制度（7 个完整章节父块）自动降级为词法检索，本地无需外部基础设施即可开箱体验。

### 4. 三层多会话隔离记忆与 HITL 并发防重放
- **三层复合隔离记忆**（`server/src/core/memory.ts`）：所有内存缓存与 MySQL 查询均严格按 `userId::sessionId` 复合键隔离；落地短期滑窗 + 超窗滚动摘要（`summary`）、意图与审批落库工单号实体抽取（`entities`）以及长期用户偏好画像（`userProfile`）三层完整闭环。
- **写操作 HITL 安全护栏**（`server/src/core/approvalStore.ts`）：报修/投诉写操作强制暂停并推送审批卡（支持多意图并发生成多张审批卡），审批续跑时串联 **15 分钟 TTL 过期校验 + `userId` 归属校验 + 内存互斥锁 + MySQL `WHERE status = 'pending'` `affectedRows` 原子锁**，杜绝并发双击重复下单与跨用户越权审批。

### 5. 前端 POST-SSE 流式交互与 Prompt Injection XSS 防护
- **流式交互与持久化**（`client/src/`）：基于 `fetch + ReadableStream` 解析 9 类 SSE 事件（含跨 chunk 拆包拼接与尾部缓冲 flush），支持 `requestAnimationFrame` 节流渲染、`AbortController` 一键中断、`localStorage` 会话持久化及刷新自动拉取 `/api/memory` 恢复历史消息。
- **零依赖惰性 DOMParser 防 XSS**（`client/src/utils/sanitizeHtml.ts`）：针对 AI 回复经 `marked` 转 HTML 后通过 `v-html` 渲染可能遭受提示词注入 XSS 的风险，采用浏览器原生惰性 `DOMParser` 严格白名单净化标签与协议属性，阻断 `<script>`、事件处理器及 `javascript:` 协议。

---

## 自动化评测结果（20 题 · 6 类场景）

评测集位于 [`eval/cases.json`](./eval/cases.json)，最新完整实测报告位于 [`eval/report.latest.json`](./eval/report.latest.json)（模型：`deepseek-chat`）：

| 评测指标 | 实测结果 | 说明 |
| :--- | :---: | :--- |
| 综合通过率 | **20 / 20 (100%)** | 覆盖问候短路、单意图只读、制度 RAG、多意图并发、HITL 写拦截、追问边界 6 类场景 |
| 意图路由准确率 | **100%** | 含单意图跳过 Planner 判定 |
| 工具调用准确率 | **100%** | 全部查询与写操作工具命中准确 |
| HITL 写操作拦截率 | **100%** | 经评测定位工具描述缺陷后由 25% 提升至 100% |
| P50 / P95 端到端延迟 | **1534 ms / 3566 ms** | 问候短路仅 **4–52 ms** |
| 平均首字延迟 (TTFT) | **1389 ms** | 流式首包响应时间 |

---

## 目录结构

```text
smart-community-agent/
├── client/                         # Vue 3 + TypeScript + Vite 前端
│   └── src/
│       ├── api/sseClient.ts        # POST-SSE 客户端（含多事件解析与中断）
│       ├── components/             # StepTimeline / ApprovalCard / CitationDrawer
│       ├── stores/chatStore.ts     # Pinia 会话、历史恢复与并发审批态管理
│       └── utils/sanitizeHtml.ts   # 惰性 DOMParser HTML 白名单防 XSS
├── server/                         # Node.js + Express + TypeScript 后端
│   └── src/
│       ├── agents/                 # PolicyAgent / ServiceAgent / BillingAgent / Registry
│       ├── core/                   # Orchestrator / ReActLoop / Memory / ApprovalStore / LLM
│       ├── db/                     # MySQL 连接池与业务/内存降级仓储层
│       ├── mcp/                    # 标准 MCP Server 与工具定义
│       ├── rag/                    # Markdown 父子分块解析、幂等入库、Qdrant/词法检索
│       └── routes/chatRoutes.ts    # SSE 流式对话、HITL 审批与记忆恢复路由
├── data/policies/                  # 4 份社区物业制度 Markdown 文档（装修/停车/宠物噪音/维修标准）
├── eval/                           # 20 题评测集、自动化评测脚本与最新评测报告
├── sql/                            # MySQL 建表脚本（schema.sql）与脱敏测试数据（seed.sql）
├── docs/architecture.md            # 系统架构与 SSE 事件契约文档
└── docker-compose.yml              # Qdrant 向量数据库本地编排
```

---

## 快速启动

### 1. 准备环境变量与可选基础设施
```powershell
copy .env.example .env
# 在 .env 中填入 LLM_API_KEY（支持阿里云百炼 DashScope、DeepSeek 或任意 OpenAI 兼容接口）

# 可选：启动 Qdrant 向量库（不启动将自动降级为全量 Markdown 词法检索）
docker compose up -d

# 可选：导入 MySQL 建表与脱敏示例数据（不启动将自动降级为内存模式）
# mysql -u root -p < sql/schema.sql
# mysql -u root -p smart_community_agent < sql/seed.sql
```

### 2. 启动后端服务（默认端口 `3001`）
```powershell
cd server
npm install

# 可选：将 data/policies/*.md 幂等导入 MySQL 父块 + Qdrant 子块
npm run ingest

# 启动 Express API 服务
npm run dev

# 可选：以 stdio 模式独立运行标准 MCP Server
# npm run dev:mcp
```

### 3. 启动 Vue 3 前端（默认端口 `5173`）
```powershell
cd client
npm install
npm run dev
```
浏览器访问 `http://127.0.0.1:5173` 即可体验。

### 4. 运行自动化评测与类型检查
```powershell
# 后端类型检查
cd server && npm run typecheck

# 前端类型检查与构建
cd client && npm run build

# 运行全部 20 条评测（需先启动后端并配置有效 LLM_API_KEY）
cd server && npm run eval

# 仅跑问候语短路测试（零 LLM 消耗）
cd server && npx tsx ../eval/run-eval.ts greeting_shortcut
```
