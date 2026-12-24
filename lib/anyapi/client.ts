import type { CostContext } from "@/lib/costs/meter";
import type { AdapterEnv } from "@/lib/env";
import { fetchPublicText } from "@/lib/http/public-fetch";
import { ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

/**
 * AnyAPI `twitter.search` and `reddit.search` (https://getanyapi.com). Provider output is untrusted
 * data and errors carry no provider bodies or credentials.
 */
export const ANYAPI_X_SEARCH_URL = "https://api.getanyapi.com/v1/run/twitter.search";
/** Published failover ceiling per page; sent as `max_cost_usd` so it cannot be exceeded. */
export const ANYAPI_X_MAX_USD = 0.003;
export const ANYAPI_REDDIT_SEARCH_URL = "https://api.getanyapi.com/v1/run/reddit.search";
/** Failover ceiling for one page of Reddit search. */
export const ANYAPI_REDDIT_MAX_USD = 0.0012;
export const ANYAPI_SHAPE_ERROR = "Invalid AnyAPI response";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function hasAnyapiKey(env: AdapterEnv = process.env): boolean {
  return Boolean(env.ANYAPI_API_KEY?.trim());
}

type AnyapiOptions = {
  env?: AdapterEnv;
  context?: CostContext;
  signal?: AbortSignal;
  gate?: PaidCallGate;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
};

/** One paid run behind the gate. Returns the rows under `output.data[field]`. */
async function runSearch(call: {
  url: string; maxUsd: number; action: string; label: string; sourceKey: string;
  field: string; input: Record<string, unknown>;
}, opts: AnyapiOptions): Promise<{ rows: Array<Record<string, unknown>>; data: Record<string, unknown> | undefined }> {
  const env = opts.env ?? process.env;
  const key = env.ANYAPI_API_KEY?.trim();
  if (!key) throw new Error("ANYAPI_API_KEY is not configured");
  const gate = opts.gate ?? ungatedPaidCall;
  return gate({
    context: opts.context ?? { sourceKey: call.sourceKey },
    provider: "anyapi",
    action: call.action,
    estimateUsd: call.maxUsd,
    signal: opts.signal,
  }, async () => {
    const { response, text } = await fetchPublicText(`${call.url}?max_cost_usd=${call.maxUsd}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(call.input),
      signal: opts.signal,
      cache: "no-store",
    }, 2_000_000, opts.fetchImpl ?? fetch, 30_000);
    if (!response.ok) throw new Error(`AnyAPI ${call.label} search failed (${response.status})`);
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { throw new Error(ANYAPI_SHAPE_ERROR); }
    opts.signal?.throwIfAborted();
    const output = isRecord(payload) && isRecord(payload.output) ? payload.output : undefined;
    const data = output && isRecord(output.data) ? output.data : undefined;
    const rows = output?.found === false ? [] : data?.[call.field];
    if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error(ANYAPI_SHAPE_ERROR);
    const costUsd = isRecord(payload) && typeof payload.costUsd === "number"
      && Number.isFinite(payload.costUsd) && payload.costUsd >= 0 ? payload.costUsd : undefined;
    return { value: { rows, data }, ...(costUsd === undefined ? {} : { costUsd }) };
  });
}

/** Keyword search (X advanced-search syntax; bare words are ANDed). Rows are ready for `mapPosts`. */
export async function anyapiXSearch(query: string, opts: AnyapiOptions & { cursor?: string } = {}): Promise<{
  records: Array<Record<string, unknown>>; cursor: string | null;
}> {
  const { rows, data } = await runSearch({
    url: ANYAPI_X_SEARCH_URL, maxUsd: ANYAPI_X_MAX_USD, action: "x_search", label: "X", sourceKey: "x",
    field: "items", input: { query, ...(opts.cursor ? { cursor: opts.cursor } : {}) },
  }, opts);
  const records = rows.map(item => {
    const posted = new Date(typeof item.createdUtc === "number" ? item.createdUtc * 1000 : NaN);
    return {
      ...item,
      author: item.authorUsername,
      ...(Number.isFinite(posted.getTime()) ? { createdAt: posted.toISOString() } : {}),
    };
  });
  return { records, cursor: typeof data?.nextCursor === "string" ? data.nextCursor : null };
}

/** Newest Reddit posts for a query (Reddit's boolean syntax is supported). */
export async function anyapiRedditSearch(query: string, opts: AnyapiOptions & {
  timeframe: "day" | "week" | "month";
}): Promise<Array<Record<string, unknown>>> {
  const { rows } = await runSearch({
    url: ANYAPI_REDDIT_SEARCH_URL, maxUsd: ANYAPI_REDDIT_MAX_USD, action: "reddit_search", label: "Reddit", sourceKey: "reddit",
    field: "posts", input: { query, sort: "new", timeframe: opts.timeframe, pages: 1 },
  }, opts);
  return rows;
}
