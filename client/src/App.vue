<script setup lang="ts">
import { marked } from "marked";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import ApprovalCard from "./components/ApprovalCard.vue";
import CitationDrawer from "./components/CitationDrawer.vue";
import StepTimeline from "./components/StepTimeline.vue";
import { useChatStore } from "./stores/chatStore";
import { sanitizeMarkdownHtml } from "./utils/sanitizeHtml";

const store = useChatStore();
const draft = ref("");
const messagesBoxRef = ref<HTMLElement | null>(null);

const activeSession = computed(() => store.getActiveSession());

const quickPrompts = [
  "你好呀",
  "帮我查一下12月还有哪些没交的物业费？",
  "周末可以在家里用电钻装修吗？",
  "查一下最近有没有停水通知，顺便看看我之前的门禁报修处理到哪一步了",
  "我家3栋2单元502厨房水管漏水了，帮我提交一个紧急报修",
];

function renderMarkdown(text: string): string {
  const rawHtml = marked.parse(text || "", { async: false }) as string;
  return sanitizeMarkdownHtml(rawHtml);
}

async function handleSend(text?: string) {
  const value = text ?? draft.value;
  if (!value.trim()) return;
  draft.value = "";
  await store.sendMessage(value);
}

watch(
  () => activeSession.value.messages.map((m) => `${m.content.length}_${m.toolTraces?.length ?? 0}`).join("|"),
  async () => {
    await nextTick();
    if (messagesBoxRef.value) {
      messagesBoxRef.value.scrollTop = messagesBoxRef.value.scrollHeight;
    }
  }
);

onMounted(() => {
  void store.initMeta();
});

onBeforeUnmount(() => {
  if (store.isStreaming) {
    store.stopStreaming();
  }
});
</script>

<template>
  <div class="layout">
    <!-- 左侧会话与 Agent 卡片栏 -->
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-logo">智</div>
        <div>
          <div class="brand-title">智居 Copilot</div>
          <div class="brand-sub">智慧社区 Multi-Agent</div>
        </div>
      </div>

      <button type="button" class="btn-new-session" @click="store.createSession">+ 新建多会话窗口</button>

      <div class="sidebar-group">
        <div class="group-label">会话列表（按 sessionId 隔离）</div>
        <div
          v-for="sess in store.sessions"
          :key="sess.sessionId"
          class="session-item"
          :class="{ active: sess.sessionId === store.activeSessionId }"
          @click="store.selectSession(sess.sessionId)"
        >
          <span>{{ sess.title }}</span>
        </div>
      </div>

      <div class="sidebar-group">
        <div class="group-label">在线子代理（AgentCard）</div>
        <div v-for="agent in store.agents" :key="agent.name" class="agent-card-mini">
          <div class="agent-name">{{ agent.name }}</div>
          <div class="agent-skills">{{ agent.skills.join(" · ") }}</div>
        </div>
      </div>

      <div v-if="store.health" class="health-box">
        <div>模型：<b>{{ store.health.model }}</b></div>
        <div>MySQL：<span>{{ store.health.storage.mysql }}</span></div>
        <div>Qdrant：<span>{{ store.health.storage.qdrant }}</span></div>
      </div>
    </aside>

    <!-- 主对话区 -->
    <main class="main">
      <header class="topbar">
        <div>
          <h2>{{ activeSession.title }}</h2>
          <span class="topbar-meta">业主：{{ store.userId }} · 会话：{{ activeSession.sessionId }}</span>
        </div>
        <button type="button" class="btn-ghost" @click="store.clearActiveSession">清空当前记忆</button>
      </header>

      <section ref="messagesBoxRef" class="messages">
        <div v-if="activeSession.messages.length === 0" class="empty-state">
          <h3>欢迎使用 智居 Copilot</h3>
          <p>支持启发式意图路由、DAG 并行子代理、父子分块 RAG 溯源与写操作 HITL 人工确认。</p>
          <div class="quick-grid">
            <button
              v-for="q in quickPrompts"
              :key="q"
              type="button"
              class="quick-chip"
              @click="handleSend(q)"
            >
              {{ q }}
            </button>
          </div>
        </div>

        <div
          v-for="msg in activeSession.messages"
          :key="msg.id"
          class="msg-row"
          :class="`msg-${msg.role}`"
        >
          <div class="bubble">
            <StepTimeline
              v-if="msg.role === 'assistant'"
              :route="msg.route"
              :plan-steps="msg.planSteps"
              :tool-traces="msg.toolTraces"
              :latency-ms="msg.latencyMs"
              :streaming="msg.streaming"
            />

            <div
              v-if="msg.role === 'assistant'"
              class="markdown-body"
              v-html="renderMarkdown(msg.content || (msg.streaming ? '正在思考并调度子代理...' : ''))"
            />
            <div v-else class="user-text">{{ msg.content }}</div>

            <template v-if="msg.approvals && msg.approvals.length > 0">
              <ApprovalCard
                v-for="apr in msg.approvals"
                :key="apr.approvalId"
                :approval="apr"
                @decide="(ok) => store.handleApproval(msg.id, apr.approvalId, ok)"
              />
            </template>

            <div v-if="msg.sources && msg.sources.length > 0" class="citation-bar">
              <button
                type="button"
                class="citation-btn"
                @click="store.openCitations(msg.sources!)"
              >
                查看 {{ msg.sources.length }} 条政策引用溯源 ↗
              </button>
            </div>

            <div v-if="msg.aborted" class="msg-note">已手动中断生成</div>
            <div v-if="msg.error" class="msg-error">{{ msg.error }}</div>
          </div>
        </div>
      </section>

      <footer class="composer">
        <input
          v-model="draft"
          type="text"
          class="composer-input"
          placeholder="输入物业问题（查账单、查停水、问装修制度、提交报修或投诉）..."
          :disabled="store.isStreaming"
          @keydown.enter="handleSend()"
        />
        <button
          v-if="store.isStreaming"
          type="button"
          class="btn-danger"
          @click="store.stopStreaming"
        >
          停止生成
        </button>
        <button
          v-else
          type="button"
          class="btn-primary"
          :disabled="!draft.trim()"
          @click="handleSend()"
        >
          发送
        </button>
      </footer>
    </main>

    <CitationDrawer
      :open="store.citationDrawerOpen"
      :sources="store.activeSources"
      @close="store.closeCitations"
    />
  </div>
</template>
