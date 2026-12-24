import type { AdapterEnv } from "@/lib/env";
import type { PaidCallGate } from "@/lib/providers/paid-call";

/**
 * Light collector contract (Slice 10 subset of the OpenNext registry).
 * Owning agents per docs/adr/agentic-workspace.md: `GtmCollectorAgent` runs
 * these collectors; `FiveSignalScorerAgent` scores the output. No Neon schema
 * or cron here yet — collectors return plain result types, the caller
 * persists and schedules.
 */

/** Subset of the OpenNext SourceType union covered by this slice. */
export type SourceType = "web_search" | "x" | "reddit";

/**
 * Source tags + provenance carried by every collected conversation, so the
 * five-signal scorer treats Firecrawl-discovered and adapter-fetched
 * conversations identically (ADR Section 1 parity requirement, issue #10).
 */
export type ConversationProvenance = {
  /** Which provider produced the data: monid | anyapi | firecrawl_alexandria | firecrawl_search | crawl4ai | tinyfish | fixture. */
  provider: string;
  sourceType: SourceType;
  /** True for bundled fixture/sample data; production persistence fails closed on it. */
  mocked: boolean;
  /** Forum package id for Firecrawl sweeps (dev-forums | ai-forums | gtm-subreddits). */
  packageId?: string;
  /** Original permalink when the canonical thread key omits comment-level context. */
  sourceUrl?: string;
  /** The exact provider query, including any subreddit qualifier. */
  query?: string;
  /** Model that supplied significance opinions, when the gateway experiment ran. */
  significanceModel?: string;
};

/** One conversation worth scoring on fit, intent, evidence, momentum and timing. */
export type CollectedConversation = {
  /** Canonical thread/post URL; the collector-level dedupe key. */
  url: string;
  title: string;
  text: string;
  author?: string;
  /** ISO timestamp when the conversation was posted, if the provider supplied a valid one. */
  postedAt?: string;
  metrics?: { likes?: number; reposts?: number; replies?: number };
  provenance: ConversationProvenance;
};

export type CollectorContext = {
  workspaceId: string;
  sourceId: string;
  /** Opaque source config (queries, packages, limit, lookbackHours, searchType, …). */
  config: Record<string, unknown>;
  signal?: AbortSignal;
  cursor?: string | null;
};

/** Injectable dependencies; tests pass fake fetch/env, Slice 3/7 passes the real gate. */
export type CollectorDeps = {
  gate?: PaidCallGate;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  env?: AdapterEnv;
};

export type CollectorResult = {
  conversations: CollectedConversation[];
  /** Fetched but filtered out, so the run can report what it read. */
  dropped?: number;
  /** Incomplete upstream coverage: one or more searches/providers failed. */
  partial?: boolean;
  failures?: string[];
  nextState?: { cursor?: string | null };
};

export interface Collector {
  readonly name: string;
  run(ctx: CollectorContext, deps?: CollectorDeps): Promise<CollectorResult>;
}
