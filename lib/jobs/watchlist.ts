import { plainQuery, queryTerms } from "@/lib/collectors/relevance";
import { eq } from "drizzle-orm";

import type { ScanSource } from "@/lib/agents/types";
import { fixturesAllowed } from "@/lib/collectors/provenance";
import type { AdapterEnv } from "@/lib/env";
import { FORUM_PACKAGES_BY_ID } from "@/lib/firecrawl/forum-packages";
import type { ProductProfile } from "@/lib/scoring/five-signals";

/**
 * The workspace watchlist: what a scan is allowed to look for, where it is
 * allowed to look, and how much of a run it may spend (issue #85).
 *
 * This module is a gate, not a shopping list. A watchlist resolves to either a
 * runnable plan or an explicit problem list; there is no "run with defaults"
 * path, because a scan that quietly invents its own sources is exactly how a
 * job with nothing configured gets recorded as a successful scan.
 *
 * Two rules carry the money story:
 * - Metered collectors run only for the Client Zero workspace, only the ones in
 *   `CAPPED_COLLECTORS`, and only behind the daily cap (`lib/jobs/spend-cap.ts`).
 *   Everyone else gets the free `fixture-watchlist` lane outside production.
 * - Forum packages are limited to the known package ids. An unknown id is a
 *   configuration error, never a silent fallback to the default sweep.
 */

/** New threads worth answering now. */
export const LIVE_WINDOW_HOURS = 72;
/** Older threads are still answerable, but they are archival, not live. */
export const ARCHIVAL_WINDOW_DAYS = 30;
/** One query per topic, capped so a fat profile cannot fan out into a big bill. */
export const MAX_QUERIES = 5;
/** Queue cap per run. A cap, never a promise: runs report what they actually found. */
export const MAX_QUEUE_ITEMS = 20;

/** Bundled sample source. Free, deterministic, non-production only. */
export const FIXTURE_COLLECTOR = "fixture-watchlist";
/**
 * Metered collectors. Not runnable in this slice: they are listed so the
 * watchlist can refuse them explicitly instead of treating an unknown name as
 * free. Enabling them needs a trusted spend gate and the durable queue first.
 */
export const PAID_COLLECTORS = ["firecrawl-forum-sweep", "x", "reddit", "crawl4ai"] as const;
/** Live sources the Client Zero workspace may run, behind the daily cap (`lib/jobs/spend-cap.ts`). */
export const CAPPED_COLLECTORS = ["reddit", "x", "firecrawl-forum-sweep"] as const;

/** Forum search for live scans: HN, Stack Overflow, GitHub and dev.to, plus LinkedIn. */
const LIVE_FORUM_PACKAGES = ["dev-forums", "linkedin-posts"];

export function isClientZero(workspaceId: string | undefined, env: AdapterEnv): boolean {
  return Boolean(workspaceId) && env.CLIENT_ZERO_WORKSPACE_ID?.trim() === workspaceId;
}

function liveSources(topics: string[], env: AdapterEnv): ScanSource[] {
  const has = (...keys: string[]) => keys.some(key => env[key]?.trim());
  return [
    ...(has("TREG_TOKEN", "FIRECRAWL_API_KEY")
      // "snippet": the providers' own search already returns the post, and extra page reads are not metered.
      ? [{ collector: "reddit", sourceId: "reddit", config: { queries: topics, limit: MAX_QUEUE_ITEMS, lookbackHours: LIVE_WINDOW_HOURS, content: "snippet", unmetered: false, openings: true } }]
      : []),
    ...(has("TREG_TOKEN", "ANYAPI_API_KEY", "FIRECRAWL_API_KEY")
      ? topics.map((query, index) => ({ collector: "x", sourceId: `x-${index + 1}`, config: { query, limit: MAX_QUEUE_ITEMS, openings: true } }))
      : []),
    // Last, so Reddit and X get the daily cap first. Search results only; the
    // credit price is required because every call is reserved against the cap.
    ...(has("TREG_TOKEN", "FIRECRAWL_API_KEY") && Number(env.FIRECRAWL_CREDIT_USD) > 0 && Number.isFinite(Number(env.FIRECRAWL_CREDIT_USD))
      ? [{ collector: "firecrawl-forum-sweep", sourceId: "forums", config: { queries: topics.map(query => plainQuery(query) || query), packages: LIVE_FORUM_PACKAGES, limit: 10, lookbackHours: LIVE_WINDOW_HOURS } }]
      : []),
  ];
}

const ALLOWED_COLLECTORS = [FIXTURE_COLLECTOR] as const;
const ALLOWED_PACKAGES = [...Object.keys(FORUM_PACKAGES_BY_ID), "gtm-subreddits"];

/** What onboarding wrote into `workspace_context`; absent means "not set". */
export type WorkspaceContextRow = {
  product: string | null;
  audience: string | null;
  competitors: string[] | null;
  topics: string[] | null;
};

export type Watchlist = {
  /** Search phrases, one per topic. */
  queries: string[];
  profile: ProductProfile;
  liveHours: number;
  archivalDays: number;
  maxItems: number;
  /** Resolved, allowlisted sources. */
  sources: ScanSource[];
};

export type WatchlistProblem =
  | "no_topics"
  | "topics_out_of_range"
  | "no_approved_source"
  | "unapproved_collector"
  | "unapproved_package"
  | "paid_source_not_enabled";

export type WatchlistResolution =
  | { ok: true; watchlist: Watchlist }
  | { ok: false; problems: WatchlistProblem[] };

export function isPaidCollector(collector: string): boolean {
  return (PAID_COLLECTORS as readonly string[]).includes(collector);
}

function cleanList(value: unknown, max: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.replace(/\s+/g, " ").trim();
    if (text.length < 2 || text.length > maxLength) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length === max) break;
  }
  return out;
}

/**
 * Turn a workspace-context row into sources, or explain why it cannot.
 *
 * The Client Zero workspace gets Reddit and X when their provider keys are set.
 * Every other workspace gets only the free fixture lane, and only outside
 * production, so an unconfigured workspace fails closed.
 */
export function resolveWatchlist(
  row: WorkspaceContextRow | null,
  env: AdapterEnv = process.env,
  workspaceId?: string,
): WatchlistResolution {
  const problems = new Set<WatchlistProblem>();
  const topics = cleanList(row?.topics, MAX_QUERIES, 100);
  if (!row || !row.topics?.length) problems.add("no_topics");
  else if (!topics.length) problems.add("topics_out_of_range");

  const competitors = cleanList(row?.competitors, 5, 60);
  const profile: ProductProfile = {
    keywords: [...new Set(topics.flatMap(queryTerms))],
    ...(competitors.length ? { competitorNames: competitors } : {}),
  };

  const sources: ScanSource[] = [];

  if (isClientZero(workspaceId, env)) {
    sources.push(...liveSources(topics, env));
  } else if (fixturesAllowed(env)) {
    sources.push({
      collector: FIXTURE_COLLECTOR,
      sourceId: "fixture",
      config: { queries: topics, limit: MAX_QUEUE_ITEMS },
    });
  }
  if (!sources.length) problems.add("no_approved_source");

  if (problems.size) return { ok: false, problems: [...problems] };

  return {
    ok: true,
    watchlist: {
      queries: topics,
      profile,
      liveHours: LIVE_WINDOW_HOURS,
      archivalDays: ARCHIVAL_WINDOW_DAYS,
      maxItems: MAX_QUEUE_ITEMS,
      sources,
    },
  };
}

/**
 * Validate sources that did not come from this module (a profile/onboarding
 * agent, a queued job, a test). Anything unrecognised is rejected; the metered
 * collectors are refused by name because this slice has no trusted spend gate,
 * and an unknown forum package throws rather than widening the sweep.
 */
export function assertSourcesAllowed(sources: ScanSource[]): void {
  for (const source of sources) {
    if (isPaidCollector(source.collector)) {
      throw new Error(`paid_source_not_enabled: ${source.collector}`);
    }
    if (!(ALLOWED_COLLECTORS as readonly string[]).includes(source.collector)) {
      throw new Error(`unapproved_collector: ${source.collector}`);
    }
    const packages = source.config.packages;
    if (packages === undefined) continue;
    if (!Array.isArray(packages)) throw new Error("unapproved_package: packages must be an array");
    for (const id of packages) {
      if (typeof id !== "string" || !ALLOWED_PACKAGES.includes(id)) {
        throw new Error(`unapproved_package: ${String(id)}`);
      }
    }
  }
}

async function loadWorkspaceContextRow(
  workspaceId: string,
): Promise<WorkspaceContextRow | null> {
  const { getDb } = await import("@/lib/db/client");
  const { workspaceContext } = await import("@/lib/db/schema");
  const [row] = await getDb()
    .select({
      product: workspaceContext.product,
      audience: workspaceContext.audience,
      competitors: workspaceContext.competitors,
      topics: workspaceContext.topics,
    })
    .from(workspaceContext)
    .where(eq(workspaceContext.workspaceId, workspaceId))
    .limit(1);
  return row ?? null;
}

/**
 * The production loader for `executeScan`. A workspace with no context row, or
 * a row with no topics, resolves to problems instead of an empty scan.
 */
export async function loadWatchlist(
  workspaceId: string,
  env: AdapterEnv = process.env,
): Promise<WatchlistResolution> {
  const row = await loadWorkspaceContextRow(workspaceId);
  return resolveWatchlist(row, env, workspaceId);
}
