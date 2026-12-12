import type { AgentCard, IntentType, SubAgent } from "../types/agent.js";
import { BillingAgent } from "./billingAgent.js";
import { PolicyAgent } from "./policyAgent.js";
import { ServiceAgent } from "./serviceAgent.js";

const agents: Record<AgentCard["name"], SubAgent> = {
  PolicyAgent: new PolicyAgent(),
  ServiceAgent: new ServiceAgent(),
  BillingAgent: new BillingAgent(),
};

export const INTENT_TO_AGENT: Record<Exclude<IntentType, "out_of_scope">, AgentCard["name"]> = {
  policy_qa: "PolicyAgent",
  announcement: "BillingAgent",
  billing: "BillingAgent",
  repair_query: "ServiceAgent",
  repair_create: "ServiceAgent",
  complaint: "ServiceAgent",
};

export function getSubAgent(name: AgentCard["name"]): SubAgent {
  return agents[name];
}

export function listAgentCards(): AgentCard[] {
  return Object.values(agents).map((a) => a.card);
}
