import { z } from "zod";
import type { PaidCallGate } from "@/lib/providers/paid-call";
import { ungatedPaidCall } from "@/lib/providers/paid-call";

export const RESEARCH_CAPABILITIES = {
  "evidence.search": { provider: "workspace", billable: false },
  "gsc.queries": { provider: "gsc", billable: false },
  "dataforseo.keyword_gap": { provider: "dataforseo", billable: true },
  "dataforseo.serp_snapshot": { provider: "dataforseo", billable: true },
  "dataforseo.ai_mentions": { provider: "dataforseo", billable: true },
  "firecrawl.competitor_change": { provider: "firecrawl", billable: true },
  "cms.read_draft": { provider: "cms", billable: false },
} as const;

export type ResearchCapability = keyof typeof RESEARCH_CAPABILITIES;
export type ResearchProvider = (typeof RESEARCH_CAPABILITIES)[ResearchCapability]["provider"];

const capabilityKeys = Object.keys(RESEARCH_CAPABILITIES) as ResearchCapability[];
const HOSTNAME_RE = /^(?!-)(?:[a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/i;
const planInput = z.strictObject({
  workspaceId: z.uuid(),
  operationId: z.string().trim().min(1).max(200),
  question: z.string().trim().min(1).max(500),
  site: z.string().trim().min(1).max(253).regex(HOSTNAME_RE),
  market: z.string().trim().min(2).max(30),
  capabilities: z.array(z.enum(capabilityKeys as [ResearchCapability, ...ResearchCapability[]])).min(1).max(8)
    .refine(keys => new Set(keys).size === keys.length),
});

export type ResearchContext = Pick<z.output<typeof planInput>, "workspaceId" | "operationId" | "question" | "site" | "market">;
export type ResearchStep = { capability: ResearchCapability; provider: ResearchProvider; billable: boolean };
export type ResearchPlan = ResearchContext & { capabilities: ResearchCapability[]; steps: ResearchStep[] };

export function createResearchPlan(input: unknown): ResearchPlan {
  const parsed = planInput.parse(input);
  return {
    ...parsed,
    steps: parsed.capabilities.map(capability => ({ capability, ...RESEARCH_CAPABILITIES[capability] })),
  };
}

export type ResearchObservation = { summary: string; sourceUrl: string; observedAt: string };
export type ResearchCall = ResearchContext & { capability: ResearchCapability };
export type ResearchConnector = {
  provider: ResearchProvider;
  estimateUsd(call: ResearchCall): Promise<number | null>;
  run(call: ResearchCall): Promise<{ observations: ResearchObservation[]; costUsd?: number }>;
};

export type ResearchResult = {
  operationId: string;
  status: "complete" | "partial" | "failed";
  steps: { capability: ResearchCapability; status: "complete" | "failed"; observations: ResearchObservation[] }[];
};

const safeObservationUrl = z.url({ protocol: /^https?$/ }).refine(value => {
  if (!/^https?:\/\//i.test(value)) return false;
  const parsed = URL.parse(value);
  return parsed !== null && !parsed.username && !parsed.password;
});

const observationSchema = z.strictObject({
  summary: z.string().trim().min(1),
  sourceUrl: safeObservationUrl,
  observedAt: z.iso.datetime({ offset: true }),
});

export async function executeResearchPlan(
  plan: ResearchPlan,
  deps: {
    workspaceId: string;
    connections: readonly ResearchProvider[];
    connectors: readonly ResearchConnector[];
    paidGate?: PaidCallGate;
  },
): Promise<ResearchResult> {
  if (plan.workspaceId !== deps.workspaceId) throw new Error("workspace_mismatch");
  const trusted = createResearchPlan({
    workspaceId: plan.workspaceId,
    operationId: plan.operationId,
    question: plan.question,
    site: plan.site,
    market: plan.market,
    capabilities: plan.capabilities,
  });
  if (JSON.stringify(plan.steps) !== JSON.stringify(trusted.steps)) throw new Error("invalid_plan");
  const providers = new Set(trusted.steps.map(step => step.provider));
  for (const provider of providers) {
    if (provider !== "workspace" && !deps.connections.includes(provider)) throw new Error("connection_required");
    if (deps.connectors.filter(connector => connector.provider === provider).length !== 1) throw new Error("connector_required");
  }
  if (trusted.steps.some(step => step.billable) && (!deps.paidGate || deps.paidGate === ungatedPaidCall)) {
    throw new Error("paid_gate_required");
  }

  const steps: ResearchResult["steps"] = [];
  for (const step of trusted.steps) {
    const connector = deps.connectors.find(candidate => candidate.provider === step.provider)!;
    const call = {
      workspaceId: trusted.workspaceId,
      operationId: trusted.operationId,
      question: trusted.question,
      site: trusted.site,
      market: trusted.market,
      capability: step.capability,
    };
    if (step.billable) {
      const estimateUsd = await connector.estimateUsd(call);
      if (estimateUsd === null || !Number.isFinite(estimateUsd) || estimateUsd <= 0) {
        throw new Error("estimate_required");
      }
      let connectorFailure: unknown;
      let response: { observations: ResearchObservation[]; costUsd?: number };
      try {
        response = await deps.paidGate!({
          context: { workspaceId: trusted.workspaceId, sourceKey: step.capability },
          provider: step.provider,
          action: step.capability,
          estimateUsd,
        }, async () => {
          try {
            const value = await connector.run(call);
            return { value, costUsd: value.costUsd };
          } catch (error) {
            connectorFailure = error;
            throw error;
          }
        });
      } catch (error) {
        if (connectorFailure !== error) throw error;
        steps.push({ capability: step.capability, status: "failed", observations: [] });
        continue;
      }
      try {
        steps.push({ capability: step.capability, status: "complete", observations: boundObservations(response.observations) });
      } catch {
        steps.push({ capability: step.capability, status: "failed", observations: [] });
      }
    } else {
      try {
        const response = await connector.run(call);
        steps.push({ capability: step.capability, status: "complete", observations: boundObservations(response.observations) });
      } catch {
        steps.push({ capability: step.capability, status: "failed", observations: [] });
      }
    }
  }
  const completedCount = steps.filter(step => step.status === "complete").length;
  const status: ResearchResult["status"] =
    completedCount === steps.length ? "complete" : completedCount === 0 ? "failed" : "partial";
  return {
    operationId: trusted.operationId,
    status,
    steps,
  };
}

function boundObservations(observations: ResearchObservation[]): ResearchObservation[] {
  if (!Array.isArray(observations)) throw new Error("invalid_observations");
  return observations.slice(0, 8).map(observation => {
    const parsed = observationSchema.parse(observation);
    return { ...parsed, summary: parsed.summary.slice(0, 400) };
  });
}
