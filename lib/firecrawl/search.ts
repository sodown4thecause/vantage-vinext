import type { CostContext } from "@/lib/costs/meter";
import type { AdapterEnv } from "@/lib/env";
import { fetchPublicText } from "@/lib/http/public-fetch";
import { ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

export type FirecrawlSearchHit = { url: string; title: string; snippet: string; date?: string };

/** Actual + estimated spend for one search, so callers stay meterable without the Neon gate. */
export type FirecrawlSearchUsage = {
  estimatedCredits: number;
  creditsUsed: number | null;
  estimatedUsd: number;
  costUsd: number | null;
};

export type FirecrawlSearchResult = { hits: FirecrawlSearchHit[]; usage: FirecrawlSearchUsage };

/** Standard web search: 2 credits per 10 results (Firecrawl search API reference, checked 13 Oct 2026). */
const CREDITS_PER_TEN_RESULTS = 2;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function hasFirecrawlApiKey(env: AdapterEnv = process.env): boolean {
  return Boolean(env.FIRECRAWL_API_KEY?.trim());
}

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
  apiKey?: string; creditUsd?: number;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
}): Promise<FirecrawlSearchResult> {
  opts.signal?.throwIfAborted();
  const key = (opts.apiKey ?? process.env.FIRECRAWL_API_KEY)?.trim();
  if (!key) throw new Error("FIRECRAWL_API_KEY is not configured");
  const creditUsd = opts.creditUsd ?? Number(process.env.FIRECRAWL_CREDIT_USD);
  if (!Number.isFinite(creditUsd) || creditUsd <= 0) throw new Error("FIRECRAWL_CREDIT_USD conversion must be configured and positive");
  const limit = Math.min(20, Math.max(1, Math.floor(opts.limit)));
  const domains = opts.includeDomains?.length ? { includeDomains: opts.includeDomains }
    : opts.excludeDomains?.length ? { excludeDomains: opts.excludeDomains } : {};
  const estimatedCredits = estimateSearchCredits(limit);
  const gate = opts.gate ?? ungatedPaidCall;
  return gate({ context: opts.context ?? { sourceKey: "firecrawl" }, provider: "firecrawl",
    action: "search", estimateUsd: estimatedCredits * creditUsd, signal: opts.signal }, async () => {
    const { response, text } = await fetchPublicText("https://api.firecrawl.dev/v2/search", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, limit, sources: ["web"], highlights: false, ...(opts.tbs ? { tbs: opts.tbs } : {}), ...domains }),
      signal: opts.signal, cache: "no-store",
    }, 1_000_000, opts.fetchImpl ?? fetch, 30_000);
    if (!response.ok) throw new Error(`Firecrawl search failed (${response.status})`);
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { throw new Error("Invalid Firecrawl search response"); }
    if (!isRecord(payload) || payload.success !== true || !isRecord(payload.data) || !Array.isArray(payload.data.web)) {
      throw new Error("Invalid Firecrawl search response");
    }
    opts.signal?.throwIfAborted();
    const hits = payload.data.web.filter(isRecord).flatMap(row => {
      if (typeof row.url !== "string" || !row.url) return [];
      const date = typeof row.date === "string" ? row.date : undefined;
      return [{ url: row.url, title: typeof row.title === "string" ? row.title : "",
        snippet: typeof row.description === "string" ? row.description : "", ...(date ? { date } : {}) }];
    });
    const credits = payload.creditsUsed;
    const creditsUsed = typeof credits === "number" && Number.isFinite(credits) && credits >= 0 ? credits : null;
    return { value: { hits, usage: { estimatedCredits, creditsUsed,
      estimatedUsd: estimatedCredits * creditUsd, costUsd: creditsUsed === null ? null : creditsUsed * creditUsd } },
      ...(creditsUsed === null ? {} : { costUsd: creditsUsed * creditUsd }) };
  });
}
