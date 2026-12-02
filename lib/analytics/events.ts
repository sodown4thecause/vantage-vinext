/**
 * Event names and payload builders for the PostHog slice (#15). Pure data so
 * the shapes are testable without a client; call sites stay one line.
 */
export const ANALYTICS_EVENTS = {
  workspaceOpened: "workspace_opened",
  pageVisited: "page_visited",
  agentRunStarted: "agent_run_started",
  agentRunCompleted: "agent_run_completed",
  approvalRequested: "approval_requested",
  approvalGranted: "approval_granted",
  approvalDenied: "approval_denied",
  exemplarSaved: "exemplar_saved",
  exemplarExcluded: "exemplar_excluded",
  exemplarRestored: "exemplar_restored",
  exemplarDeleted: "exemplar_deleted",
  skillProposed: "learning_skill_proposed",
  skillDecided: "learning_skill_decided",
  evalStarted: "learning_eval_started",
  evalScored: "learning_eval_scored",
  skillPromoted: "learning_skill_promoted",
  skillRolledBack: "learning_skill_rolled_back",
} as const;

export const WORKSPACE_TABS = ["GTM", "SEO", "GEO", "Content"] as const;

export function workspaceOpenedProperties(workspaceId: string) {
  return { workspaceId, tabs: WORKSPACE_TABS };
}

export function pageVisitedProperties(routePath: string, workspaceId: string) {
  return { routePath, workspaceId };
}

export function approvalDecisionProperties(input: {
  workspaceId: string;
  approvalId: string;
  provider: string;
  action: string;
  estimateUsd: number;
  decision: "approve" | "deny";
}) {
  return { ...input };
}

/** Scan runs are the only agent work with a queue entry point today. */
export function agentRunProperties(input: {
  workspaceId: string;
  runId: string;
  agentClass?: string;
  outcome?: string;
}) {
  return {
    workspaceId: input.workspaceId,
    runId: input.runId,
    agent: input.agentClass ?? "GtmCollectorAgent",
    ...(input.outcome ? { outcome: input.outcome } : {}),
  };
}

/**
 * Exemplar lifecycle telemetry (#89): ids and labels only. Excerpt, why,
 * permalink and draft diff text must never reach analytics — return the five
 * allowlisted fields explicitly, never spread the input, so untrusted extras
 * cannot leak even if a caller passes them.
 */
export function exemplarEventProperties(input: {
  workspaceId: string;
  exemplarId: string;
  community: string;
  split: string;
  judgment: string;
}) {
  return {
    workspaceId: input.workspaceId,
    exemplarId: input.exemplarId,
    community: input.community,
    split: input.split,
    judgment: input.judgment,
  };
}

/**
 * Reviewed-learning telemetry (#90): ids, labels and counts only. Skill diff,
 * exemplar text, rationale and permalinks must never reach analytics.
 */
export function learningEventProperties(input: {
  workspaceId: string;
  proposalId?: string;
  runId?: string;
  community?: string;
  kind?: string;
  decision?: string;
  version?: number;
  totalThreads?: number;
  scoredThreads?: number;
}) {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}
