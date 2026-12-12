import type { AgentCard, HealthInfo, RemoteMemorySnapshot } from "../types/chat";

export interface SSEHandlers {
  onEvent: (eventName: string, data: unknown) => void;
  onError: (err: Error) => void;
  onFinish: () => void;
}

function dispatchSSEFrame(frame: string, handlers: SSEHandlers): void {
  if (!frame.trim()) return;
  let eventName = "message";
  const dataLines: string[] = [];

  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }

  const rawData = dataLines.join("\n");
  if (!rawData) return;

  try {
    handlers.onEvent(eventName, JSON.parse(rawData));
  } catch {
    handlers.onEvent(eventName, rawData);
  }
}

/**
 * 基于 fetch + ReadableStream 的自定义 SSE 客户端：
 * - 支持 POST Body 传参（原生 EventSource 仅支持 GET）
 * - 支持 AbortController 随时中断生成
 * - 正确处理跨 chunk 拆包及流结束尾帧缓冲 flush
 */
export async function streamChatSSE(
  payload: { userId: string; sessionId: string; message: string },
  signal: AbortSignal,
  handlers: SSEHandlers
): Promise<void> {
  try {
    const res = await fetch("/api/chat/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-user-id": payload.userId,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok || !res.body) {
      let detail = `请求失败 (${res.status})`;
      try {
        const errBody = (await res.json()) as { message?: string };
        if (errBody?.message) detail = errBody.message;
      } catch {
        // ignore
      }
      throw new Error(detail);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        dispatchSSEFrame(frame, handlers);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      dispatchSSEFrame(buffer, handlers);
    }

    handlers.onFinish();
  } catch (err) {
    if (signal.aborted) {
      handlers.onFinish();
      return;
    }
    handlers.onError(err instanceof Error ? err : new Error(String(err)));
  }
}

export async function submitApproval(userId: string, approvalId: string, approved: boolean) {
  const res = await fetch("/api/chat/approve", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-user-id": userId,
    },
    body: JSON.stringify({ userId, approvalId, approved }),
  });
  const json = (await res.json()) as {
    code: number;
    message: string;
    data: { status: "approved" | "rejected"; result?: unknown } | null;
  };
  if (!res.ok && json.code === 0) {
    return { code: res.status, message: json.message || `HTTP ${res.status}`, data: null };
  }
  return json;
}

export async function fetchAgents(): Promise<AgentCard[]> {
  const res = await fetch("/api/agents");
  if (!res.ok) return [];
  const json = (await res.json()) as { data?: AgentCard[] };
  return json.data ?? [];
}

export async function fetchHealth(): Promise<HealthInfo | null> {
  try {
    const res = await fetch("/api/health");
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: HealthInfo };
    return json.data ?? null;
  } catch {
    return null;
  }
}

export async function fetchRemoteMemory(
  userId: string,
  sessionId: string
): Promise<RemoteMemorySnapshot | null> {
  try {
    const qs = new URLSearchParams({ userId, sessionId }).toString();
    const res = await fetch(`/api/memory?${qs}`, {
      headers: { "x-user-id": userId },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: RemoteMemorySnapshot };
    return json.data ?? null;
  } catch {
    return null;
  }
}

export async function clearRemoteMemory(userId: string, sessionId: string): Promise<void> {
  const res = await fetch("/api/memory/clear", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-user-id": userId,
    },
    body: JSON.stringify({ userId, sessionId }),
  });
  if (!res.ok) {
    throw new Error(`清空会话失败 (${res.status})`);
  }
}
