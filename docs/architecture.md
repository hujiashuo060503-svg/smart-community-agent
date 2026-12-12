# 智居 Copilot · 智慧社区 Multi-Agent 系统架构与协议说明

## 1. 系统架构总览

本项目采用 **Vue 3 + TypeScript + Node.js (Express) + MySQL + Qdrant + Zod + MCP** 全栈架构，面向社区政策问答、物业账单公告查询与报修/投诉工单办理，实现了多会话隔离三层记忆、启发式路由与 DAG 并发编排、写操作人工确认（HITL）、安全熔断控制与离线自动化评测闭环：

```text
Vue 3 + TS 前端（流式对话 + 步骤时间线 + 并发 HITL 确认卡 + 引用抽屉 + DOMParser 防 XSS + AbortController）
   │  POST /api/chat/stream   (9 类自定义 SSE 事件流)
   │  POST /api/chat/approve  (写操作人工审批续跑 + 归属/TTL/原子防重放)
   │  GET  /api/memory/:sid   (刷新历史恢复与会话记忆读取)
   ▼
Express + TypeScript API (:3001)
   │
   ▼
Orchestrator（核心编排引擎）
   ├─ 0. 规则短路：高频问候语直接回复（4–52ms，零 LLM 消耗）
   ├─ 1. 三层多会话记忆（MySQL 持久化 + 本地降级，按 userId::sessionId 复合隔离）
   ├─ 2. 意图与实体识别（Zod 强校验 JSON 输出，抽取意图、工单/月度实体与用户偏好）
   ├─ 3. 启发式路由：简单单意图跳过 Planner 直达子 Agent；多意图走 Planner 生成 DAG
   ├─ 4. 拓扑分层 + Promise.all() 并发执行无依赖步骤
   └─ 5. 子 Agent 调度（统一 AgentCard 抽象）
         ├─ PolicyAgent  ──► 父子分块 RAG（Qdrant 180 字滑窗子块召回 → MySQL 父块回表去重 → [1][2] 溯源）
         ├─ ServiceAgent ──► 原生 ReAct 循环 + MCP 工单工具（只读自动执行，报修/投诉触发 HITL 拦截）
         └─ BillingAgent ──► 原生 ReAct 循环 + MCP 账单/公告工具（动态注入当前日期 + MySQL 查询）
```

---

## 2. 自定义 SSE 事件协议（前后端契约）

服务端 `POST /api/chat/stream` 返回 `Content-Type: text/event-stream`，每条事件格式为：

```text
event: <EventType>
data: <JSON Payload>
```

| EventType | 含义 | Payload 示例 | 前端展示方式 |
| :--- | :--- | :--- | :--- |
| `route` | 意图识别与路由结果 | `{"intents":["policy","repair"],"skipPlanning":false}` | 折叠思考条显示命中意图 |
| `plan` | Planner 生成的 DAG 计划 | `{"steps":[{"id":"s1","agent":"PolicyAgent","dependsOn":[]}]}` | 展示步骤清单与并行分组 |
| `tool_start` | 开始调用 MCP 工具 | `{"stepId":"s1","tool":"query_complaints","args":{...}}` | 步骤条进入 loading 态 |
| `tool_end` | MCP 工具执行完成 | `{"stepId":"s1","tool":"query_complaints","ok":true,"durationMs":86}` | 步骤条打勾并展示耗时 |
| `approval_required` | **写操作 HITL 拦截** | `{"approvalId":"apr_xxx","tool":"create_repair_order","args":{...},"summary":"为 3 栋 502 提交水管漏水报修"}` | 渲染确认/取消交互卡片（支持并发多卡） |
| `sources` | RAG 引用溯源列表 | `[{"index":1,"docTitle":"物业装饰装修管理办法","snippet":"..."}]` | 底部展示可点击引用角标与抽屉 |
| `delta` | 流式正文增量片段 | `{"content":"根据《物业管理条例》[1]..."}` | `rAF` 节流增量渲染（经惰性 `DOMParser` XSS 净化） |
| `error` | 异常/熔断提示 | `{"code":"MAX_STEPS_EXCEEDED","message":"..."}` | 展示友好错误与重试提示 |
| `done` | 本轮对话结束 | `{"sessionId":"...","latencyMs":1534}` | 结束 loading 态 |

---

## 3. 安全边界与容错设计

- **跨用户会话与审批隔离**：内存缓存与数据库检索统一按 `userId::sessionId` 隔离；支持可选 Bearer Token 与 `x-user-id` 一致性校验。
- **HITL 并发幂等防重放**：审批记录具备 15 分钟 TTL、归属用户校验、进程内互斥锁与 MySQL `WHERE status = 'pending'` 原子 `affectedRows` 校验，防止双击并发重复下单。
- **前端 Prompt Injection 防御**：AI 输出经 `marked` 渲染前通过浏览器原生惰性 `DOMParser` 白名单净化 HTML 标签及协议，阻断 `<script>`、`on*` 事件属性与 `javascript:` 链接。
- **ReAct 尾步收敛与熔断**：在 `step === maxSteps` 时自动卸载 `tools` 强制模型基于已有上下文总结回答，配合单步超时防止死循环与长时间阻塞。
- **零外部依赖降级**：Qdrant / MySQL 不可用时自动通过共享 Markdown 解析器全量加载 `data/policies/*.md` 降级词法检索，保证本地开发与离线演示可用性。
