import type { CollectedConversation } from "@/lib/collectors/types";
import type { CostContext } from "@/lib/costs/meter";
import type { FiveSignalScore } from "@/lib/scoring/five-signals";

/**
 * Shared agent-layer types. Pure data: safe to import from both Durable Object
 * classes and plain-node vitest runs. Every feature agent stores workspace
 * state, resumable runs and operation-scoped approval attempts.
 */

/** The four workspace tabs plus shared infrastructure agents (ADR Section 1). */
export type AgentTab = "Shared" | "GTM" | "SEO" | "GEO" | "Content";

export type RunStatus = "running" | "done" | "failed";

/** One durable progress marker inside a run; replayed milestones are idempotent. */
export type RunMilestone = {
  key: string;
  at: string;
  detail?: Record<string, unknown>;
};

/**
 * A source checkpoint is written once immediately after collection and again
 * after scoring. The raw batch therefore survives a scorer/RPC failure without
 * another collector call, while the scored batch reconstructs the whole run.
 */
export type ScanSourceCheckpoint = {
  sourceId: string;
  status: "collected" | "scored";
  collectedAt: string;
  completedAt?: string;
  conversations: CollectedConversation[];
  collected: number;
  scored: number;
  skipped: number;
  ranked: RankedConversation[];
  failures: string[];
  /** The cursor after this source completed; absent means no cursor update. */
  cursor?: string | null;
};

/** A resumable agent run, including the original input and faithful result. */
export type RunRecord = {
  operationId: string;
  agent: string;
  workspaceId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
  milestones: RunMilestone[];
  error?: string;
  scanRequest?: ScanRequest;
  checkpoints?: Record<string, ScanSourceCheckpoint>;
  result?: ScanResult;
};

export type ApprovalStatus = "pending" | "approved" | "denied" | "consumed" | "failed";

/**
 * One operation-scoped, single-use approval attempt. A failed execution never
 * reuses its consumed grant: the next attempt requires a new human decision.
 */
export type ApprovalRecord = {
  id: string;
  context: CostContext;
  provider: string;
  action: string;
  estimateUsd: number;
  operationId: string;
  attempt: number;
  previousAttemptId?: string;
  status: ApprovalStatus;
  requestedAt: string;
  decidedAt?: string;
  actor?: string;
  /** Stable execution key for this operation attempt. */
  idempotencyKey?: string;
  consumedAt?: string;
  failedAt?: string;
  failure?: string;
};

/** A conversation after five-signal scoring; the unit stored in DO state. */
export type RankedConversation = {
  conversation: CollectedConversation;
  score: FiveSignalScore;
  operationId: string;
  rankedAt: string;
};

export type ScoreBatchResult = {
  scored: number;
  skipped: number;
  ranked: RankedConversation[];
};

/** One source a scan should sweep, addressed by the Slice 10 collector registry. */
export type ScanSource = {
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

export type ScanResult = {
  operationId: string;
  collected: number;
  scored: number;
  /** Already ranked at the current scorer version — skipped, not rescored. */
  skipped: number;
  ranked: RankedConversation[];
  partial: boolean;
  failures: string[];
  /** Effective per-source cursors after this run. */
  cursors: Record<string, string | null>;
  /** True when returned from durable state or shared with an in-flight caller. */
  replayed: boolean;
};

/** Unsigned authenticated-queue payload. operationId survives Queue retries. */
export type ScanQueueMessage = {
  /** Named GtmCollectorAgent DO; must equal scan.workspaceId. */
  agentId: string;
  scan: ScanRequest;
};

/** HMAC-SHA-256 signature over the canonical unsigned payload (lowercase hex). */
export type AuthenticatedScanQueueMessage = ScanQueueMessage & {
  signature: string;
};
