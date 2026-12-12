import { defineStore } from "pinia";
import { ref } from "vue";
import {
  clearRemoteMemory,
  fetchAgents,
  fetchHealth,
  fetchRemoteMemory,
  streamChatSSE,
  submitApproval,
} from "../api/sseClient";
import type {
  AgentCard,
  ApprovalItem,
  ChatTurnMessage,
  HealthInfo,
  PlanStepItem,
  RouteTrace,
  SourceItem,
} from "../types/chat";

export interface SessionTab {
  sessionId: string;
  title: string;
  messages: ChatTurnMessage[];
  hydrated?: boolean;
}

const SESSION_META_STORAGE_KEY = "smart_community_sessions_v1";

function generateSessionId(): string {
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function loadInitialSessionTabs(): SessionTab[] {
  try {
    const raw = localStorage.getItem(SESSION_META_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Array<{ sessionId: string; title: string }>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((item) => ({
          sessionId: item.sessionId,
          title: item.title || "物业咨询会话",
          messages: [],
          hydrated: false,
        }));
      }
    }
  } catch {
    // ignore storage parse error
  }
  const initialId = generateSessionId();
  const initial = [{ sessionId: initialId, title: "当前物业咨询", messages: [], hydrated: false }];
  saveSessionTabsMeta(initial);
  return initial;
}

function saveSessionTabsMeta(tabs: SessionTab[]): void {
  try {
    localStorage.setItem(
      SESSION_META_STORAGE_KEY,
      JSON.stringify(tabs.map((t) => ({ sessionId: t.sessionId, title: t.title })))
    );
  } catch {
    // ignore quota errors
  }
}

export const useChatStore = defineStore("chat", () => {
  const userId = ref("u_1001");
  const sessions = ref<SessionTab[]>(loadInitialSessionTabs());
  const activeSessionId = ref(sessions.value[0]?.sessionId ?? generateSessionId());
  const agents = ref<AgentCard[]>([]);
  const health = ref<HealthInfo | null>(null);
  const isStreaming = ref(false);
  const activeSources = ref<SourceItem[]>([]);
  const citationDrawerOpen = ref(false);

  let currentAbortController: AbortController | null = null;

  function getActiveSession(): SessionTab {
    const found = sessions.value.find((s) => s.sessionId === activeSessionId.value);
    if (found) return found;
    return sessions.value[0]!;
  }

  async function hydrateSessionHistory(sess: SessionTab): Promise<void> {
    if (sess.hydrated || sess.messages.length > 0) return;
    sess.hydrated = true;
    const snap = await fetchRemoteMemory(userId.value, sess.sessionId);
    if (snap?.shortTermMessages && snap.shortTermMessages.length > 0 && sess.messages.length === 0) {
      sess.messages = snap.shortTermMessages
        .filter((m): m is typeof m & { role: "user" | "assistant" } => m.role === "user" || m.role === "assistant")
        .map((m, idx) => ({
          id: `hist_${idx}_${Date.now()}`,
          role: m.role,
          content: m.content,
          createdAt: m.createdAt.slice(11, 19) || m.createdAt,
        }));
    }
  }

  async function initMeta() {
    const [agentList, healthInfo] = await Promise.all([fetchAgents(), fetchHealth()]);
    agents.value = agentList;
    health.value = healthInfo;
    await hydrateSessionHistory(getActiveSession());
  }

  function createSession() {
    if (isStreaming.value) stopStreaming();
    const id = generateSessionId();
    sessions.value.unshift({
      sessionId: id,
      title: `新会话 ${sessions.value.length + 1}`,
      messages: [],
      hydrated: true,
    });
    activeSessionId.value = id;
    saveSessionTabsMeta(sessions.value);
  }

  function selectSession(id: string) {
    if (isStreaming.value) stopStreaming();
    activeSessionId.value = id;
    void hydrateSessionHistory(getActiveSession());
  }

  async function clearActiveSession() {
    if (isStreaming.value) stopStreaming();
    const sess = getActiveSession();
    sess.messages = [];
    await clearRemoteMemory(userId.value, sess.sessionId).catch(() => {});
  }

  function openCitations(sources: SourceItem[]) {
    activeSources.value = sources;
    citationDrawerOpen.value = true;
  }

  function closeCitations() {
    citationDrawerOpen.value = false;
  }

  function stopStreaming() {
    if (currentAbortController) {
      currentAbortController.abort();
      currentAbortController = null;
    }
    isStreaming.value = false;
    const sess = getActiveSession();
    const last = sess.messages[sess.messages.length - 1];
    if (last && last.role === "assistant" && last.streaming) {
      last.streaming = false;
      last.aborted = true;
    }
  }

  async function sendMessage(rawText: string) {
    const text = rawText.trim();
    if (!text || isStreaming.value) return;

    const sess = getActiveSession();
    sess.hydrated = true;
    if (sess.messages.length === 0) {
      sess.title = text.slice(0, 14) + (text.length > 14 ? "..." : "");
      saveSessionTabsMeta(sessions.value);
    }

    sess.messages.push({
      id: `u_${Date.now()}`,
      role: "user",
      content: text,
      createdAt: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
    });

    const assistantMsg: ChatTurnMessage = {
      id: `a_${Date.now() + 1}`,
      role: "assistant",
      content: "",
      createdAt: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
      streaming: true,
      toolTraces: [],
      approvals: [],
      sources: [],
    };
    sess.messages.push(assistantMsg);
    const reactiveMsg = sess.messages[sess.messages.length - 1]!;

    isStreaming.value = true;
    currentAbortController = new AbortController();

    let pendingDelta = "";
    let rafId: number | null = null;
    const flushDelta = () => {
      if (pendingDelta) {
        reactiveMsg.content += pendingDelta;
        pendingDelta = "";
      }
      rafId = null;
    };

    await streamChatSSE(
      {
        userId: userId.value,
        sessionId: sess.sessionId,
        message: text,
      },
      currentAbortController.signal,
      {
        onEvent(eventName, payload) {
          const data = payload as Record<string, unknown>;
          switch (eventName) {
            case "route":
              reactiveMsg.route = data as unknown as RouteTrace;
              break;
            case "plan":
              reactiveMsg.planSteps = (data.steps as PlanStepItem[]) ?? [];
              break;
            case "tool_start":
              reactiveMsg.toolTraces?.push({
                id: `${String(data.tool)}_${Date.now()}_${Math.random()}`,
                stepId: data.stepId ? String(data.stepId) : undefined,
                agent: String(data.agent ?? ""),
                tool: String(data.tool ?? ""),
                args: (data.args as Record<string, unknown>) ?? {},
                status: "running",
              });
              break;
            case "tool_end": {
              const traces = reactiveMsg.toolTraces ?? [];
              const incomingStepId = data.stepId ? String(data.stepId) : undefined;
              const target = [...traces]
                .reverse()
                .find(
                  (t) =>
                    t.tool === String(data.tool) &&
                    t.status === "running" &&
                    (!incomingStepId || t.stepId === incomingStepId)
                );
              if (target) {
                target.status = data.ok ? "success" : "error";
                target.durationMs = Number(data.durationMs ?? 0);
                target.summary = String(data.summary ?? "");
              }
              break;
            }
            case "approval_required": {
              const nextApproval: ApprovalItem = {
                approvalId: String(data.approvalId ?? ""),
                agent: String(data.agent ?? ""),
                tool: String(data.tool ?? ""),
                args: (data.args as Record<string, unknown>) ?? {},
                summary: String(data.summary ?? ""),
                status: "pending",
              };
              const list = reactiveMsg.approvals ?? [];
              if (!list.some((a) => a.approvalId === nextApproval.approvalId)) {
                reactiveMsg.approvals = [...list, nextApproval];
              }
              break;
            }
            case "sources":
              reactiveMsg.sources = (data.items as SourceItem[]) ?? [];
              break;
            case "delta":
              pendingDelta += String(data.content ?? "");
              if (rafId === null) {
                rafId = requestAnimationFrame(flushDelta);
              }
              break;
            case "error":
              reactiveMsg.error = String(data.message ?? "发生未知错误");
              break;
            case "done":
              if (rafId !== null) {
                cancelAnimationFrame(rafId);
                flushDelta();
              }
              reactiveMsg.latencyMs = Number(data.latencyMs ?? 0);
              reactiveMsg.streaming = false;
              break;
          }
        },
        onError(err) {
          if (rafId !== null) {
            cancelAnimationFrame(rafId);
            flushDelta();
          }
          reactiveMsg.error = err.message;
          reactiveMsg.streaming = false;
          isStreaming.value = false;
          currentAbortController = null;
        },
        onFinish() {
          if (rafId !== null) {
            cancelAnimationFrame(rafId);
            flushDelta();
          }
          reactiveMsg.streaming = false;
          isStreaming.value = false;
          currentAbortController = null;
        },
      }
    );
  }

  async function handleApproval(messageId: string, approvalId: string, approved: boolean) {
    const sess = getActiveSession();
    const msg = sess.messages.find((m) => m.id === messageId);
    const targetApproval = msg?.approvals?.find((a) => a.approvalId === approvalId);
    if (!msg || !targetApproval || targetApproval.status !== "pending") return;

    targetApproval.status = "submitting";
    try {
      const res = await submitApproval(userId.value, targetApproval.approvalId, approved);
      if (res.code === 0 && res.data) {
        targetApproval.status = res.data.status;
        targetApproval.result = res.data.result;
      } else {
        targetApproval.status = "pending";
        msg.error = res.message;
      }
    } catch (err) {
      targetApproval.status = "pending";
      msg.error = err instanceof Error ? err.message : "提交审批失败";
    }
  }

  return {
    userId,
    sessions,
    activeSessionId,
    agents,
    health,
    isStreaming,
    activeSources,
    citationDrawerOpen,
    getActiveSession,
    initMeta,
    createSession,
    selectSession,
    clearActiveSession,
    openCitations,
    closeCitations,
    stopStreaming,
    sendMessage,
    handleApproval,
  };
});
