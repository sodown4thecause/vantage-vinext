import type { CostContext } from "@/lib/costs/meter";
import type { AdapterEnv } from "@/lib/env";
import { fetchPublicText, isPublicHttpUrl } from "@/lib/http/public-fetch";
import { ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";
import { hasTregToken, providerFetch } from "@/lib/treg/client";

/** Snippets can contain provider highlights. Use them for discovery only. */
export type FirecrawlSearchHit = { url: string; title: string; snippet: string; date?: string; position: number };

/** Actual + estimated spend for one search, so callers stay meterable without the Neon gate. */
export type FirecrawlSearchUsage = {
  estimatedCredits: number;
  creditsUsed: number | null;
  estimatedUsd: number;
  costUsd: number | null;
};

export type FirecrawlSearchResult = { jobId: string | null; hits: FirecrawlSearchHit[]; usage: FirecrawlSearchUsage };

/** Standard web search: 2 credits per 10 results (Firecrawl search API reference, checked 13 Oct 2026). */
const CREDITS_PER_TEN_RESULTS = 2;
const SEARCH_URL = "https://api.firecrawl.dev/v2/search";

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function hasFirecrawlApiKey(env: AdapterEnv = process.env): boolean {
  return hasTregToken(env) || Boolean(env.FIRECRAWL_API_KEY?.trim());
}

/** What a Firecrawl v2 answer says it cost: a search, a page, or an Alexandria call. */
export const firecrawlCost = (creditUsd: number) => (payload: unknown): number | undefined => {
  if (!isRecord(payload)) return undefined;
  const data = isRecord(payload.data) ? payload.data : {};
  const metadata = isRecord(data.metadata) ? data.metadata : {};
  const credits = [payload.creditsUsed, data.creditsCost, metadata.creditsUsed].find((value) => typeof value === "number");
  return typeof credits === "number" ? credits * creditUsd : undefined;
};

/** Estimated Firecrawl credits for a search at this result limit (2 credits per 10 results). */
export function estimateSearchCredits(limit: number): number {
  const clamped = Math.min(20, Math.max(1, Math.floor(limit)));
  return Math.ceil(clamped / 10) * CREDITS_PER_TEN_RESULTS;
}

/** Firecrawl's time filter for a lookback window. */
export function firecrawlTbs(lookbackHours: number): string {
  if (lookbackHours <= 24) return "qdr:d";
  if (lookbackHours <= 168) return "qdr:w";
  return "qdr:m";
}

/**
 * Meterable Firecrawl web search (`POST /v2/search`), fetch-based and Workers-safe.
 * `includeDomains` and `excludeDomains` are mutually exclusive upstream.
 * Pass `gate` once Slice 3/7 lands the paid-call runtime (budget + opt-in);
 * the default pass-through performs no budget enforcement.
 */
export async function firecrawlSearch(query: string, opts: {
  limit: number; tbs?: string; includeDomains?: string[]; excludeDomains?: string[];
  context?: CostContext; signal?: AbortSignal; gate?: PaidCallGate;
  apiKey?: string; creditUsd?: number; env?: AdapterEnv;
  /** Our own shared research, for no single customer. */
  internal?: boolean;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
}): Promise<FirecrawlSearchResult> {
  opts.signal?.throwIfAborted();
  const env = opts.env ?? process.env;
  const key = (opts.apiKey ?? env.FIRECRAWL_API_KEY)?.trim();
  if (!key && !hasTregToken(env)) throw new Error("FIRECRAWL_API_KEY is not configured");
  const creditUsd = opts.creditUsd ?? Number(process.env.FIRECRAWL_CREDIT_USD);
  if (!Number.isFinite(creditUsd) || creditUsd <= 0) throw new Error("FIRECRAWL_CREDIT_USD conversion must be configured and positive");
  const limit = Math.min(20, Math.max(1, Math.floor(opts.limit)));
  const domains = opts.includeDomains?.length ? { includeDomains: opts.includeDomains }
    : opts.excludeDomains?.length ? { excludeDomains: opts.excludeDomains } : {};
  const estimatedCredits = estimateSearchCredits(limit);
  const gate = opts.gate ?? ungatedPaidCall;
  const send = providerFetch({
    provider: "firecrawl", feature: "search", workspaceId: opts.context?.workspaceId, internal: opts.internal,
    costOf: firecrawlCost(creditUsd), env, fetchImpl: opts.fetchImpl,
  });
  return gate({ context: opts.context ?? { sourceKey: "firecrawl" }, provider: "firecrawl",
    action: "search", estimateUsd: estimatedCredits * creditUsd, signal: opts.signal }, async () => {
    const { response, text } = await fetchPublicText(SEARCH_URL, {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, limit, sources: ["web"], ...(opts.tbs ? { tbs: opts.tbs } : {}), ...domains }),
      signal: opts.signal, cache: "no-store",
    }, 1_000_000, send.fetch, 30_000);
    if (!response.ok) throw new Error(`Firecrawl search failed (${response.status})`);
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { throw new Error("Invalid Firecrawl search response"); }
    if (!isRecord(payload) || payload.success !== true || !isRecord(payload.data) || !Array.isArray(payload.data.web)) {
      throw new Error("Invalid Firecrawl search response");
    }
    opts.signal?.throwIfAborted();
    const jobId = isUuid(payload.id) ? payload.id : null;
    const hits = payload.data.web.flatMap((row, index) => {
      if (!isRecord(row) || typeof row.url !== "string" || !row.url) return [];
      const date = typeof row.date === "string" ? row.date : undefined;
      return [{ url: row.url, title: typeof row.title === "string" ? row.title : "",
        snippet: typeof row.description === "string" ? row.description : "", position: index + 1,
        ...(date ? { date } : {}) }];
    });
    const credits = payload.creditsUsed;
    const creditsUsed = typeof credits === "number" && Number.isFinite(credits) && credits >= 0 ? credits : null;
    return { value: { jobId, hits, usage: { estimatedCredits, creditsUsed,
      estimatedUsd: estimatedCredits * creditUsd, costUsd: creditsUsed === null ? null : creditsUsed * creditUsd } },
      recorded: send.viaTreg, ...(creditsUsed === null ? {} : { costUsd: creditsUsed * creditUsd }) };
  });
}

/** shortcut: adapter only, wire after the caller can persist consent and deduplicate by search job. */
export async function submitFirecrawlSearchFeedback(search: Pick<FirecrawlSearchResult, "jobId" | "hits">, opts: {
  consent: boolean;
  rating: "good" | "partial";
  usefulPositions: readonly number[];
  isPermittedUrl: (url: string) => boolean;
  apiKey?: string;
  signal?: AbortSignal;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
}): Promise<{ feedbackId: string; creditsRefunded: number | null; alreadySubmitted: boolean } | null> {
  if (opts.consent !== true || !isUuid(search.jobId) || !opts.usefulPositions.length ||
    (opts.rating !== "good" && opts.rating !== "partial")) return null;
  const positions = [...new Set(opts.usefulPositions)];
  const eligible = positions.length <= 50 && positions.every(position => {
    if (!Number.isSafeInteger(position) || position < 1) return false;
    const hit = search.hits.find(hit => hit.position === position);
    return hit && isPublicHttpUrl(hit.url) && opts.isPermittedUrl(hit.url);
  });
  if (!eligible) return null;

  const key = (opts.apiKey ?? process.env.FIRECRAWL_API_KEY)?.trim();
  if (!key) throw new Error("FIRECRAWL_API_KEY is not configured");
  const { response, text } = await fetchPublicText(`${SEARCH_URL}/${search.jobId}/feedback`, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ rating: opts.rating, valuableResults: positions.map(position => ({ source: "web", position })) }),
    signal: opts.signal, cache: "no-store",
  }, 64_000, opts.fetchImpl ?? fetch);
  if (!response.ok) throw new Error(`Firecrawl search feedback failed (${response.status})`);
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { throw new Error("Invalid Firecrawl search feedback response"); }
  if (!isRecord(payload) || payload.success !== true || !isUuid(payload.feedbackId) ||
    (payload.alreadySubmitted !== undefined && typeof payload.alreadySubmitted !== "boolean")) {
    throw new Error("Invalid Firecrawl search feedback response");
  }
  const alreadySubmitted = payload.alreadySubmitted === true;
  const credits = payload.creditsRefunded;
  const reportedCredits = typeof credits === "number" && Number.isFinite(credits) && credits >= 0 ? credits : null;
  return { feedbackId: payload.feedbackId, creditsRefunded: alreadySubmitted ? 0 : reportedCredits, alreadySubmitted };
}
