export interface AgentCard {
  name: string;
  description: string;
  supportedIntents: string[];
  skills: string[];
}

export interface HealthInfo {
  service: string;
  model: string;
  maxSteps: number;
  storage: {
    mysql: string;
    qdrant: string;
  };
}

export interface RouteTrace {
  intents: string[];
  skipPlanning: boolean;
  reason: string;
}

export interface PlanStepItem {
  id: string;
  agent: string;
  query: string;
  dependsOn: string[];
}

export interface ToolTraceItem {
  id: string;
  stepId?: string;
  agent: string;
  tool: string;
  args: Record<string, unknown>;
  status: "running" | "success" | "error";
  durationMs?: number;
  summary?: string;
}

export interface ApprovalItem {
  approvalId: string;
  agent: string;
  tool: string;
  args: Record<string, unknown>;
  summary: string;
  status: "pending" | "submitting" | "approved" | "rejected";
  result?: unknown;
}

export interface SourceItem {
  index: number;
  parentId: number;
  docTitle: string;
  sectionTitle?: string;
  snippet: string;
  score?: number;
}

export interface RemoteMemorySnapshot {
  sessionId: string;
  userId: string;
  summary: string | null;
  shortTermMessages: Array<{
    role: "user" | "assistant" | "system";
    content: string;
    createdAt: string;
  }>;
  userProfile: Record<string, string>;
  recentEntities: Array<{
    intent: string;
    entities: Record<string, string>;
    createdAt: string;
  }>;
  persistedToMySQL: boolean;
}

export interface ChatTurnMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  streaming?: boolean;
  aborted?: boolean;
  error?: string;
  latencyMs?: number;
  route?: RouteTrace;
  planSteps?: PlanStepItem[];
  toolTraces?: ToolTraceItem[];
  approvals?: ApprovalItem[];
  sources?: SourceItem[];
}
