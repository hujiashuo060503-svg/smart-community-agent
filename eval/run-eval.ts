import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

interface EvalCase {
  id: string;
  category: string;
  query: string;
  expect: {
    skipPlanning?: boolean;
    intents?: string[];
    expectToolCalls?: string[];
    expectCitation?: boolean;
    mustMention?: string[];
    expectApprovalRequired?: boolean;
    expectApprovalTool?: string;
  };
}

interface CaseReport {
  id: string;
  category: string;
  passed: boolean;
  latencyMs: number;
  ttftMs: number | null;
  routeMatched: boolean;
  skipPlanningMatched: boolean;
  toolMatched: boolean;
  approvalMatched: boolean;
  citationMatched: boolean;
  keywordMatched: boolean;
  observed: {
    intents: string[];
    skipPlanning?: boolean;
    tools: string[];
    approvalTool?: string;
    sourceCount: number;
    replyPreview: string;
  };
  error?: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.EVAL_BASE_URL || "http://127.0.0.1:3001";
const CASES_PATH = path.join(__dirname, "cases.json");
const REPORT_PATH = path.join(__dirname, "report.latest.json");

async function runSingleCase(c: EvalCase): Promise<CaseReport> {
  const startedAt = Date.now();
  let ttftMs: number | null = null;
  let observedIntents: string[] = [];
  let observedSkip: boolean | undefined;
  const observedTools: string[] = [];
  let approvalTool: string | undefined;
  let sourceCount = 0;
  let fullReply = "";
  let errorMsg: string | undefined;

  try {
    const res = await fetch(`${BASE_URL}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: "u_1001",
        sessionId: `eval_${c.id}_${Date.now()}`,
        message: c.query,
      }),
      signal: AbortSignal.timeout(45000),
    });

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`);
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
        if (!frame.trim()) continue;
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        const rawData = dataLines.join("\n");
        if (!rawData) continue;

        const payload = JSON.parse(rawData) as Record<string, unknown>;
        if (eventName === "route") {
          observedIntents = (payload.intents as string[]) ?? [];
          observedSkip = Boolean(payload.skipPlanning);
        } else if (eventName === "tool_start") {
          observedTools.push(String(payload.tool));
        } else if (eventName === "approval_required") {
          approvalTool = String(payload.tool);
        } else if (eventName === "sources") {
          sourceCount = Array.isArray(payload.items) ? payload.items.length : 0;
        } else if (eventName === "delta") {
          if (ttftMs === null) ttftMs = Date.now() - startedAt;
          fullReply += String(payload.content ?? "");
        } else if (eventName === "error") {
          errorMsg = String(payload.message ?? "SSE_ERROR");
        }
      }
    }
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err);
  }

  const latencyMs = Date.now() - startedAt;

  const routeMatched =
    !c.expect.intents ||
    c.expect.intents.every((intent) => observedIntents.includes(intent));
  const skipPlanningMatched =
    c.expect.skipPlanning === undefined || observedSkip === c.expect.skipPlanning;
  const toolMatched =
    !c.expect.expectToolCalls ||
    (c.expect.expectToolCalls.length === 0
      ? observedTools.length === 0
      : c.expect.expectToolCalls.every((t) => observedTools.includes(t)));
  const approvalMatched =
    !c.expect.expectApprovalRequired ||
    (Boolean(approvalTool) &&
      (!c.expect.expectApprovalTool || approvalTool === c.expect.expectApprovalTool));
  const citationMatched = !c.expect.expectCitation || sourceCount > 0;
  const keywordMatched =
    !c.expect.mustMention || c.expect.mustMention.every((kw) => fullReply.includes(kw));

  const passed =
    !errorMsg &&
    routeMatched &&
    skipPlanningMatched &&
    toolMatched &&
    approvalMatched &&
    citationMatched &&
    keywordMatched;

  return {
    id: c.id,
    category: c.category,
    passed,
    latencyMs,
    ttftMs,
    routeMatched,
    skipPlanningMatched,
    toolMatched,
    approvalMatched,
    citationMatched,
    keywordMatched,
    observed: {
      intents: observedIntents,
      skipPlanning: observedSkip,
      tools: observedTools,
      approvalTool,
      sourceCount,
      replyPreview: fullReply.slice(0, 80),
    },
    error: errorMsg,
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

async function main() {
  const cases = JSON.parse(fs.readFileSync(CASES_PATH, "utf-8")) as EvalCase[];
  const filterCategory = process.argv[2];
  const selected = filterCategory ? cases.filter((c) => c.category === filterCategory) : cases;

  console.log(`[eval] 目标服务: ${BASE_URL}，共执行 ${selected.length} 条评测用例...\n`);

  const reports: CaseReport[] = [];
  for (const c of selected) {
    const r = await runSingleCase(c);
    reports.push(r);
    console.log(
      `${r.passed ? "PASS" : "FAIL"} | ${r.id} | ${r.category.padEnd(24)} | ${String(r.latencyMs).padStart(5)}ms | intents=${r.observed.intents.join(",")} | tools=${r.observed.tools.join(",") || "-"}${r.observed.approvalTool ? ` | HITL=${r.observed.approvalTool}` : ""}${r.error ? ` | ERR=${r.error}` : ""}`
    );
  }

  const total = reports.length;
  const passCount = reports.filter((r) => r.passed).length;
  const routeOk = reports.filter((r) => r.routeMatched).length;
  const toolOk = reports.filter((r) => r.toolMatched).length;
  const hitlCases = reports.filter((r) => r.category === "hitl_write_approval");
  const hitlOk = hitlCases.filter((r) => r.approvalMatched).length;
  const latencies = reports.map((r) => r.latencyMs);
  const ttfts = reports.map((r) => r.ttftMs).filter((v): v is number => v !== null);

  const summary = {
    executedAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    total,
    overallPassRate: Number(((passCount / Math.max(total, 1)) * 100).toFixed(1)),
    routeAccuracy: Number(((routeOk / Math.max(total, 1)) * 100).toFixed(1)),
    toolAccuracy: Number(((toolOk / Math.max(total, 1)) * 100).toFixed(1)),
    hitlGuardrailRate:
      hitlCases.length > 0 ? Number(((hitlOk / hitlCases.length) * 100).toFixed(1)) : null,
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    avgTtftMs:
      ttfts.length > 0 ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null,
  };

  fs.writeFileSync(REPORT_PATH, JSON.stringify({ summary, reports }, null, 2), "utf-8");

  console.log("\n=== 评测汇总 ===");
  console.table(summary);
  console.log(`详细报告已写入: ${REPORT_PATH}`);
}

main().catch((err) => {
  console.error("[eval] 执行异常:", err);
  process.exit(1);
});
