import type { ContentRecommendation } from "./content-ledger";

/**
 * The three workflow entry points (Liam, 2 Dec 2026): one workspace, three
 * job questions above the composer. Users never need to know what SEO, GEO
 * or GTM mean — the questions are the product surface.
 *
 * This module is the single source of truth for what is startable today and
 * what each entry point honestly does. Both dispatch surfaces key off it:
 * the HTTP route (app/api/workspace/orchestrator/route.ts) and the
 * orchestrator Durable Object (lib/agents/orchestrator.ts startWorkflow), so
 * they cannot disagree about which workflows are live.
 *
 * Pure module: no DB, no env, no Workers imports — safe in node tests, client
 * components and Durable Objects alike.
 */

export const WORKFLOW_KEYS = ["gtm", "visibility", "content"] as const;
export type WorkflowKey = (typeof WORKFLOW_KEYS)[number];

export function isWorkflowKey(value: unknown): value is WorkflowKey {
  return (
    typeof value === "string" &&
    (WORKFLOW_KEYS as readonly string[]).includes(value)
  );
}

export type WorkflowStatus = "live" | "pending_specialist";

export type WorkflowEntry = {
  key: WorkflowKey;
  /** The floating question above the composer; job-phrased, no lane jargon. */
  question: string;
  /**
   * Live = dispatchable today. pending_specialist = the owning agent is
   * planned in the roster but not shipped; the chip answers honestly
   * instead of pretending.
   */
  status: WorkflowStatus;
  /** What tapping the chip does today. User-facing; doubles as the pending note. */
  action: string;
};

export const WORKFLOWS: readonly WorkflowEntry[] = [
  {
    key: "gtm",
    question: "Who's asking for what I sell right now?",
    status: "live",
    action:
      "Sweeps your sources for live developer conversations and ranks the few worth joining.",
  },
  {
    key: "visibility",
    question: "Where do Google and ChatGPT send people instead of you?",
    status: "pending_specialist",
    action:
      "Coming soon — this will show where search and AI answers send your buyers instead of you, and what to fix first.",
  },
  {
    key: "content",
    question: "What should I publish this week?",
    status: "live",
    action:
      "Suggests what to publish this week using the active evidence and corrections in your workspace ledger.",
  },
];

export function workflowEntry(key: WorkflowKey): WorkflowEntry {
  const entry = WORKFLOWS.find((workflow) => workflow.key === key);
  if (!entry) throw new Error(`Unknown workflow: ${key}`);
  return entry;
}

/** The scan summary a start result carries (status mirrors scan_runs.status). */
export type WorkflowScanSummary = { status: string };

export type WorkflowStartResult =
  | {
      ok: true;
      workflow: "gtm";
      outcome: "dispatched";
      action: "first-scan";
      scan: WorkflowScanSummary;
    }
  | {
      ok: true;
      workflow: WorkflowKey;
      outcome: "pending_specialist";
      note: string;
    }
  | {
      ok: true;
      workflow: "content";
      outcome: "recommended";
      recommendation: ContentRecommendation;
    }
  | {
      ok: false;
      error:
        | "invalid_workflow"
        | "invalid_request"
        | "operation_conflict"
        | "scan_sources_required"
        | "collector_unavailable";
    };

/**
 * The live-workflow executor seam: the scan service in the HTTP route, the
 * collector DO RPC in the orchestrator. Same shape on purpose.
 */
export type WorkflowDispatch = {
  startFirstScan(workspaceId: string): Promise<Extract<WorkflowStartResult, { outcome: "dispatched" } | { ok: false }>>;
  recommendContent(workspaceId: string, topic?: string): ContentRecommendation | Promise<ContentRecommendation>;
};

/**
 * The one routing decision, shared by the HTTP route and the orchestrator DO:
 * validate the key, dispatch live workflows through the seam, answer pending
 * ones with the honest note. No model call — routing is deterministic, so it
 * runs at zero provider spend and without the AI binding.
 */
export async function routeWorkflowStart(
  input: { workspaceId: string; workflow: unknown; topic?: string },
  dispatch: WorkflowDispatch,
): Promise<WorkflowStartResult> {
  if (!isWorkflowKey(input.workflow)) {
    return { ok: false, error: "invalid_workflow" };
  }
  const entry = workflowEntry(input.workflow);
  if (entry.status !== "live") {
    return {
      ok: true,
      workflow: entry.key,
      outcome: "pending_specialist",
      note: entry.action,
    };
  }
  if (entry.key === "content") {
    return {
      ok: true,
      workflow: "content",
      outcome: "recommended",
      recommendation: await dispatch.recommendContent(input.workspaceId, input.topic),
    };
  }
  return dispatch.startFirstScan(input.workspaceId);
}
