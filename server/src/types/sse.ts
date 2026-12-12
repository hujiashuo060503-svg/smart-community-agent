import type { Response } from "express";

export type SSEEventMap = {
  route: {
    intents: string[];
    skipPlanning: boolean;
    reason: string;
  };
  plan: {
    steps: Array<{
      id: string;
      agent: string;
      query: string;
      dependsOn: string[];
    }>;
  };
  tool_start: {
    stepId?: string;
    agent: string;
    tool: string;
    args: Record<string, unknown>;
  };
  tool_end: {
    stepId?: string;
    agent: string;
    tool: string;
    ok: boolean;
    durationMs: number;
    summary: string;
  };
  approval_required: {
    approvalId: string;
    agent: string;
    tool: string;
    args: Record<string, unknown>;
    summary: string;
  };
  sources: {
    items: Array<{
      index: number;
      parentId: number;
      docTitle: string;
      sectionTitle?: string;
      snippet: string;
      score?: number;
    }>;
  };
  delta: {
    content: string;
  };
  error: {
    code: string;
    message: string;
  };
  done: {
    sessionId: string;
    latencyMs: number;
    skippedPlanning?: boolean;
  };
};

export type SSEEventName = keyof SSEEventMap;

export type SSEEmitter = <K extends SSEEventName>(
  event: K,
  payload: SSEEventMap[K]
) => void;

/**
 * 为 Express Response 封装强类型 SSE 发送器
 */
export function createSSEEmitter(res: Response): SSEEmitter {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  return (event, payload) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
}
