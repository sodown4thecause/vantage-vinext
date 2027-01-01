import type { CostContext } from "@/lib/costs/meter";
import type { AdapterEnv } from "@/lib/env";
import { estimateSearchCredits, firecrawlSearch, firecrawlTbs, type FirecrawlSearchHit } from "@/lib/firecrawl/search";
import { DEFAULT_FORUM_PACKAGES, type ForumPackage } from "@/lib/firecrawl/forum-packages";
import { isPaidCallDenied, type PaidCallGate } from "@/lib/providers/paid-call";

export type ForumSweepConfig = {
  queries: string[];
  /** Defaults to the dev-forums + ai-forums packages; pass `gtmSubredditPackage(...)` for the GTM sweep. */
  packages?: ForumPackage[];
  /** Results per search, clamped to 1..20 by the client. Default 10. */
  limit?: number;
  /** Lookback window mapped onto Firecrawl's `tbs` filter. Default 168 (one week). */
  lookbackHours?: number;
};

export type ForumSweepHit = FirecrawlSearchHit & { packageId: string; query: string; subreddit?: string };
export type ForumSweepFailure = { packageId: string; query: string; error: string };
export type ForumSweepUsage = {
  estimatedCredits: number;
  creditsUsed: number;
  estimatedUsd: number;
  costUsd: number;
};
export type ForumSweepResult = {
  hits: ForumSweepHit[];
  failures: ForumSweepFailure[];
  searches: number;
  usage: ForumSweepUsage;
};

type SweepSearch = { packageId: string; query: string; includeDomains: string[]; subreddit?: string };

/** One search per (package × query), or per subreddit plus one for any remaining domains. */
export function forumSweepPlan(config: ForumSweepConfig): SweepSearch[] {
  const queries = [...new Set(config.queries.map(q => q.trim()).filter(Boolean))];
  const packages = config.packages?.length ? config.packages : DEFAULT_FORUM_PACKAGES;
  const plan: SweepSearch[] = [];
  for (const pack of packages) {
    for (const query of queries) {
      if (pack.subreddits?.length) {
        for (const subreddit of pack.subreddits) {
          plan.push({ packageId: pack.id, query: `${query} site:reddit.com/r/${subreddit}`,
            includeDomains: ["reddit.com"], subreddit });
        }
        const nonRedditDomains = pack.includeDomains.filter(domain => domain !== "reddit.com");
        if (nonRedditDomains.length) {
          plan.push({ packageId: pack.id, query, includeDomains: nonRedditDomains });
        }
      } else {
        plan.push({ packageId: pack.id, query, includeDomains: pack.includeDomains });
      }
    }
  }
  return plan;
}

/** Pre-run credit estimate for the whole sweep, for the Slice 3/7 daily-budget gate. */
export function estimateForumSweepCredits(config: ForumSweepConfig): number {
  return forumSweepPlan(config).length * estimateSearchCredits(config.limit ?? 10);
}

/**
 * Firecrawl forum sweep (issue #10). Runs the plan sequentially, records
 * per-search failures instead of aborting the whole sweep, and dedupes hits
 * by URL across packages. Abort signals and paid-call denials are terminal.
 */
export async function firecrawlForumSweep(config: ForumSweepConfig, opts: {
  context?: CostContext; signal?: AbortSignal; gate?: PaidCallGate;
  apiKey?: string; creditUsd?: number; env?: AdapterEnv;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
} = {}): Promise<ForumSweepResult> {
  opts.signal?.throwIfAborted();
  const plan = forumSweepPlan(config);
  if (!plan.length) throw new Error("Forum sweep needs at least one non-empty query");
  const limit = config.limit ?? 10;
  const tbs = firecrawlTbs(config.lookbackHours ?? 168);
  const hits: ForumSweepHit[] = [];
  const failures: ForumSweepFailure[] = [];
  const seen = new Set<string>();
  const usage: ForumSweepUsage = { estimatedCredits: 0, creditsUsed: 0, estimatedUsd: 0, costUsd: 0 };
  for (const search of plan) {
    opts.signal?.throwIfAborted();
    try {
      const result = await firecrawlSearch(search.query, {
        limit, tbs, includeDomains: search.includeDomains,
        context: opts.context, signal: opts.signal, gate: opts.gate,
        ...(opts.apiKey !== undefined ? { apiKey: opts.apiKey } : {}),
        ...(opts.env ? { env: opts.env } : {}),
        ...(opts.creditUsd !== undefined ? { creditUsd: opts.creditUsd } : {}),
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      });
      usage.estimatedCredits += result.usage.estimatedCredits;
      usage.creditsUsed += result.usage.creditsUsed ?? 0;
      usage.estimatedUsd += result.usage.estimatedUsd;
      usage.costUsd += result.usage.costUsd ?? 0;
      for (const hit of result.hits) {
        if (seen.has(hit.url)) continue;
        seen.add(hit.url);
        hits.push({ ...hit, packageId: search.packageId, query: search.query,
          ...(search.subreddit ? { subreddit: search.subreddit } : {}) });
      }
    } catch (error) {
      opts.signal?.throwIfAborted();
      if (isPaidCallDenied(error)) throw error;
      failures.push({ packageId: search.packageId, query: search.query,
        error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { hits, failures, searches: plan.length, usage };
}
