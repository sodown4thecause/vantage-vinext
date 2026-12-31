import type { AdapterEnv } from "@/lib/env";
import type { CostContext } from "@/lib/costs/meter";
import { firecrawlCost } from "@/lib/firecrawl/search";
import { fetchPublicText } from "@/lib/http/public-fetch";
import { ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";
import { hasTregToken, providerFetch } from "@/lib/treg/client";

/**
 * Firecrawl Alexandria capability bridge (`POST /v2/scrape` with an
 * `alexandria` request array). Provider responses are untrusted data: only
 * the validated shape leaves this module, and errors carry no provider bodies
 * or credentials.
 */
export const ALEXANDRIA_URL = "https://api.firecrawl.dev/v2/scrape";
export const ALEXANDRIA_SHAPE_ERROR = "Invalid Firecrawl Alexandria response";
export const DEFAULT_X_ALEXANDRIA_PROVIDER = "fiber-ai";
export const DEFAULT_X_ALEXANDRIA_CAPABILITY = "x/search";
/** Conservative pre-run reservation for one X keyword search. */
export const X_ALEXANDRIA_ESTIMATED_CREDITS = 20;
/**
 * Safe fallback when FIRECRAWL_CREDIT_USD is missing or invalid: deliberately
 * above Firecrawl's highest published starter per-credit rate (~$0.0053) so a
 * budget gate never approves under-priced spend.
 */
export const FALLBACK_FIRECRAWL_CREDIT_USD = 0.01;

export type AlexandriaFetch = (input: string, init?: RequestInit) => Promise<Response>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const cleanString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

const nonNegativeNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export type AlexandriaCall = {
  provider: string;
  capability: string;
  options?: Record<string, unknown>;
  requestId?: string;
  timeout?: number;
};

export type AlexandriaItem = {
  provider: string;
  capability: string;
  creditsCost: number | null;
  data: unknown;
  records?: number | unknown[];
  error?: string;
};

export type AlexandriaResult = {
  scrapeId: string | null;
  items: AlexandriaItem[];
  creditsCost: number | null;
};

export function firecrawlCreditUsd(env: AdapterEnv = process.env): number {
  const configured = Number(env.FIRECRAWL_CREDIT_USD);
  return Number.isFinite(configured) && configured > 0 ? configured : FALLBACK_FIRECRAWL_CREDIT_USD;
}

export function xAlexandriaConfig(env: AdapterEnv = process.env): { provider: string; capability: string } {
  return {
    provider: cleanString(env.FIRECRAWL_X_PROVIDER) ?? DEFAULT_X_ALEXANDRIA_PROVIDER,
    capability: cleanString(env.FIRECRAWL_X_CAPABILITY) ?? DEFAULT_X_ALEXANDRIA_CAPABILITY,
  };
}

function parseAlexandriaResponse(payload: unknown): AlexandriaResult {
  if (!isRecord(payload) || payload.success !== true || !isRecord(payload.data) || !Array.isArray(payload.data.alexandria)
    || !payload.data.alexandria.length) {
    throw new Error(ALEXANDRIA_SHAPE_ERROR);
  }
  const items: AlexandriaItem[] = payload.data.alexandria.map(raw => {
    if (!isRecord(raw)) throw new Error(ALEXANDRIA_SHAPE_ERROR);
    const provider = cleanString(raw.provider);
    const capability = cleanString(raw.capability);
    if (!provider || !capability) throw new Error(ALEXANDRIA_SHAPE_ERROR);
    // `records` is the provider's record count (number) in the live API;
    // older fixtures may inline an array of records. Accept both, reject other shapes.
    if (raw.records != null && !Array.isArray(raw.records) && typeof raw.records !== "number") {
      throw new Error(ALEXANDRIA_SHAPE_ERROR);
    }
    if (raw.error != null && typeof raw.error !== "string") throw new Error(ALEXANDRIA_SHAPE_ERROR);
    const error = cleanString(raw.error);
    return {
      provider,
      capability,
      creditsCost: nonNegativeNumber(raw.creditsCost),
      data: raw.data ?? null,
      ...(Array.isArray(raw.records) ? { records: raw.records } : {}),
      ...(error ? { error } : {}),
    };
  });
  return {
    scrapeId: cleanString(payload.scrape_id) ?? null,
    items,
    creditsCost: nonNegativeNumber(payload.data.creditsCost),
  };
}

export async function firecrawlAlexandria(call: AlexandriaCall, opts: {
  apiKey?: string;
  env?: AdapterEnv;
  context?: CostContext;
  signal?: AbortSignal;
  gate?: PaidCallGate;
  estimateCredits?: number;
  creditUsd?: number;
  action?: string;
  fetchImpl?: AlexandriaFetch;
} = {}): Promise<AlexandriaResult> {
  opts.signal?.throwIfAborted();
  const env = opts.env ?? process.env;
  const key = cleanString(opts.apiKey) ?? cleanString(env.FIRECRAWL_API_KEY);
  if (!key && !hasTregToken(env)) throw new Error("FIRECRAWL_API_KEY is not configured");
  const provider = cleanString(call.provider);
  const capability = cleanString(call.capability);
  if (!provider || !capability) throw new Error("Firecrawl Alexandria provider and capability are required");
  const creditUsd = opts.creditUsd ?? firecrawlCreditUsd(env);
  if (!Number.isFinite(creditUsd) || creditUsd <= 0) {
    throw new Error("FIRECRAWL_CREDIT_USD conversion must be configured and positive");
  }
  const requestedEstimate = opts.estimateCredits ?? 1;
  if (!Number.isFinite(requestedEstimate) || requestedEstimate <= 0) {
    throw new Error("Alexandria credit estimate must be positive");
  }
  const estimateUsd = requestedEstimate * creditUsd;
  const requestId = cleanString(call.requestId);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (requestId) headers["x-request-id"] = requestId;
  const entry = {
    provider,
    capability,
    ...(call.options ? { options: call.options } : {}),
    ...(requestId ? { requestId } : {}),
    ...(call.timeout !== undefined ? { timeout: call.timeout } : {}),
  };
  const gate = opts.gate ?? ungatedPaidCall;
  const action = opts.action ?? "alexandria";
  const send = providerFetch({
    provider: "firecrawl", feature: action, workspaceId: opts.context?.workspaceId,
    costOf: firecrawlCost(creditUsd), env, fetchImpl: opts.fetchImpl,
  });
  return gate({
    context: opts.context ?? { sourceKey: "firecrawl" },
    provider: "firecrawl",
    action,
    estimateUsd,
    signal: opts.signal,
  }, async () => {
    const { response, text } = await fetchPublicText(ALEXANDRIA_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ alexandria: [entry] }),
      signal: opts.signal,
      cache: "no-store",
    }, 2_000_000, send.fetch, 30_000);
    if (!response.ok) throw new Error(`Firecrawl Alexandria failed (${response.status})`);
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { throw new Error(ALEXANDRIA_SHAPE_ERROR); }
    opts.signal?.throwIfAborted();
    const result = parseAlexandriaResponse(payload);
    return {
      value: result,
      recorded: send.viaTreg,
      ...(result.creditsCost === null ? {} : { costUsd: result.creditsCost * creditUsd }),
    };
  });
}

export type AlexandriaXSearchOptions = {
  cursor?: string;
  apiKey?: string;
  env?: AdapterEnv;
  context?: CostContext;
  signal?: AbortSignal;
  gate?: PaidCallGate;
  creditUsd?: number;
  fetchImpl?: AlexandriaFetch;
  requestId?: string;
  timeout?: number;
};

export type AlexandriaXSearchResult = {
  provider: string;
  capability: string;
  records: Array<Record<string, unknown>>;
  cursor: string | null;
  creditsCost: number | null;
};

function extractTweets(item: AlexandriaItem): { records: Array<Record<string, unknown>>; cursor: string | null } | undefined {
  const data = item.data;
  let rows: unknown;
  const cursorSources: unknown[] = [];
  if (isRecord(data)) {
    const output = data.output;
    if (isRecord(output)) {
      cursorSources.push(output.cursor, output.nextCursor, output.next_cursor, data.cursor, data.nextCursor, data.next_cursor);
      if (Array.isArray(output.tweets)) rows = output.tweets;
      else if (Array.isArray(data.tweets)) rows = data.tweets;
    } else {
      cursorSources.push(data.cursor, data.nextCursor, data.next_cursor);
      if (Array.isArray(data.tweets)) rows = data.tweets;
      else if (Array.isArray(output)) rows = output;
    }
  }
  if (rows === undefined && Array.isArray(item.records)) rows = item.records;
  if (!Array.isArray(rows) || rows.some(row => !isRecord(row))) return undefined;
  const cursor = cursorSources.find((value): value is string => Boolean(cleanString(value)));
  return {
    records: rows as Array<Record<string, unknown>>,
    cursor: cleanString(cursor) ?? null,
  };
}

/** X keyword search through Firecrawl Alexandria (`fiber-ai` / `x/search` by default). */
export async function alexandriaXSearch(
  query: string,
  opts: AlexandriaXSearchOptions = {},
): Promise<AlexandriaXSearchResult> {
  const q = query.trim();
  if (!q) throw new Error("Alexandria X search needs a query");
  const env = opts.env ?? process.env;
  const { provider, capability } = xAlexandriaConfig(env);
  const result = await firecrawlAlexandria({
    provider,
    capability,
    options: { query: q, ...(opts.cursor ? { cursor: opts.cursor } : {}) },
    ...(opts.requestId ? { requestId: opts.requestId } : {}),
    ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}),
  }, {
    ...(opts.apiKey !== undefined ? { apiKey: opts.apiKey } : {}),
    env,
    ...(opts.context ? { context: opts.context } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.gate ? { gate: opts.gate } : {}),
    ...(opts.creditUsd !== undefined ? { creditUsd: opts.creditUsd } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    estimateCredits: X_ALEXANDRIA_ESTIMATED_CREDITS,
    action: "x_search",
  });
  const item = result.items[0];
  if (!item) throw new Error(ALEXANDRIA_SHAPE_ERROR);
  if (item.error) throw new Error("Firecrawl Alexandria X search failed");
  const tweets = extractTweets(item);
  if (!tweets) throw new Error(ALEXANDRIA_SHAPE_ERROR);
  return {
    provider,
    capability,
    records: tweets.records,
    cursor: tweets.cursor,
    creditsCost: item.creditsCost ?? result.creditsCost,
  };
}

/**
 * Backup Reddit post search (`scrapecreators` / `reddit/search-posts`, 1 credit).
 * Rows are returned as the provider sent them; callers validate each field.
 */
export async function alexandriaRedditSearch(
  query: string,
  timeframe: "day" | "week" | "month",
  opts: { env?: AdapterEnv; context?: CostContext; signal?: AbortSignal; gate?: PaidCallGate; fetchImpl?: AlexandriaFetch } = {},
): Promise<Array<Record<string, unknown>>> {
  const result = await firecrawlAlexandria({
    provider: "scrapecreators",
    capability: "reddit/search-posts",
    options: { query, sort: "new", timeframe },
  }, { ...opts, estimateCredits: 1, action: "reddit_search" });
  const item = result.items[0];
  if (!item || item.error) throw new Error("Firecrawl Alexandria Reddit search failed");
  const data = isRecord(item.data) && isRecord(item.data.output) ? item.data.output : item.data;
  const posts = isRecord(data) && Array.isArray(data.posts) ? data.posts : item.records;
  if (!Array.isArray(posts) || !posts.every(isRecord)) throw new Error(ALEXANDRIA_SHAPE_ERROR);
  return posts;
}
