import type { CollectedConversation } from "@/lib/collectors/types";
import type { CostContext } from "@/lib/costs/meter";
import type { ProblemGroupOutcome } from "@/lib/queue/problem-groups";
import type {
  ProblemPipelineGroupResult,
  ProblemPipelinePlan,
} from "@/lib/queue/problem-pipeline";
import type { FiveSignalScore } from "@/lib/scoring/five-signals";

/**
 * Shared agent-layer types (Slice 7, issue #7). Pure data: safe to import from
 * both the Durable Object classes and plain-node vitest runs. The ADR roster
 * (docs/adr/agentic-workspace.md Section 1) owns the naming; every feature
 * agent stores `{ workspaceId, runs, approvals, spend }` plus its own tables.
 */

/** The four workspace tabs plus shared infrastructure agents (ADR Section 1). */
export type AgentTab = "Shared" | "GTM" | "SEO" | "GEO" | "Content";

export type RunStatus = "running" | "done" | "failed";

/** One durable progress marker inside a run; replayed milestones are idempotent. */
export type RunMilestone = {
  /** Stable within a run, e.g. `collected:x`, `scored`, `stored`. */
  key: string;
  at: string;
  detail?: Record<string, unknown>;
};

/**
 * A resumable agent run. `operationId` is the idempotency key shared with Pi's
 * durable `submit()`/`wait()` — inbound event id, queue message id, or a
 * deterministic scheduler key — so a retried submission never runs twice.
 */
export type RunRecord = {
  operationId: string;
  agent: string;
  workspaceId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
  milestones: RunMilestone[];
  error?: string;
};

export type ApprovalStatus = "pending" | "approved" | "denied" | "consumed";

/**
 * Our approval record — Pi Durable has NO approvals step, so spend/send
 * gating lives here (ADR Section 2). Approved records are single-use: the
 * gate consumes them exactly once, keyed by `idempotencyKey`, so a crash
 * replay (`replay: "unsafe"` tool) cannot double-spend.
 */
export type ApprovalRecord = {
  id: string;
  context: CostContext;
  provider: string;
  action: string;
  estimateUsd: number;
  status: ApprovalStatus;
  requestedAt: string;
  decidedAt?: string;
  actor?: string;
  /** Set when the gate consumed the approval; the tool execution's operationId. */
  idempotencyKey?: string;
};

/** A conversation after five-signal scoring; the unit stored in DO state. */
export type RankedConversation = {
  conversation: CollectedConversation;
  score: FiveSignalScore;
  /** Scan run that produced this ranked row. */
  operationId: string;
  rankedAt: string;
};

/** One source a scan should sweep, addressed by the Slice 10 collector registry. */
export type ScanSource = {
  /** Key of `lib/collectors/registry.ts` (`firecrawl-forum-sweep` | `x`). */
  collector: string;
  sourceId: string;
  config: Record<string, unknown>;
  cursor?: string | null;
};

export type ScanRequest = {
  workspaceId: string;
  /** Idempotent across queue retries, cron overlaps and crash recovery. */
  operationId: string;
  sources: ScanSource[];
};

/** Bounded problem-group summary for workflow/execution payloads. */
export type ScanProblemGroupSummary = {
  id: string;
  title: string;
  outcome: ProblemGroupOutcome;
  finding: string;
};

export type ScanResult = {
  operationId: string;
  collected: number;
  scored: number;
  /** Already ranked at the current scorer version — skipped, not rescored. */
  skipped: number;
  ranked: RankedConversation[];
  partial: boolean;
  failures: string[];
  /** One line per source that ran: how many posts it kept. Empty on replay. */
  sources?: string[];
  /** Per-source cursors for incremental since-last-post polling. */
  cursors: Record<string, string | null>;
  /** True when this result was replayed from an already-completed run. */
  replayed: boolean;
  /** Consolidated recurring-problem plan computed from this scan's ranked conversations. */
  problemPlan?: ProblemPipelinePlan;
  /** Per-group findings, synthesis/coherence/opportunity when injected. */
  problemGroups?: ProblemPipelineGroupResult[];
  /** Bounded text summary rendered from `problemPlan`. */
  problemFindings?: string;
};

/** Queue envelope for the first-scan handoff (issue #7): producers enqueue
 * with the agent DO id; the DO's `queue()` handler runs the scan. */
export type ScanQueueMessage = {
  /** Durable Object id name of the owning GtmCollectorAgent instance. */
  agentId: string;
  scan: ScanRequest;
};
