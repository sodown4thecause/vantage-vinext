import type { CostContext } from "@/lib/costs/meter";
import type { AdapterEnv } from "@/lib/env";
import { fetchPublicText } from "@/lib/http/public-fetch";
import { ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

/**
 * AnyAPI `twitter.search` (https://getanyapi.com). Provider output is untrusted
 * data and errors carry no provider bodies or credentials.
 */
export const ANYAPI_X_SEARCH_URL = "https://api.getanyapi.com/v1/run/twitter.search";
/** Published failover ceiling per page; sent as `max_cost_usd` so it cannot be exceeded. */
export const ANYAPI_X_MAX_USD = 0.003;
export const ANYAPI_SHAPE_ERROR = "Invalid AnyAPI response";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function hasAnyapiKey(env: AdapterEnv = process.env): boolean {
  return Boolean(env.ANYAPI_API_KEY?.trim());
}

/** Keyword search (X advanced-search syntax; bare words are ANDed). Rows are ready for `mapPosts`. */
export async function anyapiXSearch(query: string, opts: {
  env?: AdapterEnv;
  cursor?: string;
  context?: CostContext;
  signal?: AbortSignal;
  gate?: PaidCallGate;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
} = {}): Promise<{ records: Array<Record<string, unknown>>; cursor: string | null }> {
  const env = opts.env ?? process.env;
  const key = env.ANYAPI_API_KEY?.trim();
  if (!key) throw new Error("ANYAPI_API_KEY is not configured");
  const gate = opts.gate ?? ungatedPaidCall;
  return gate({
    context: opts.context ?? { sourceKey: "x" },
    provider: "anyapi",
    action: "x_search",
    estimateUsd: ANYAPI_X_MAX_USD,
    signal: opts.signal,
  }, async () => {
    const { response, text } = await fetchPublicText(`${ANYAPI_X_SEARCH_URL}?max_cost_usd=${ANYAPI_X_MAX_USD}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, ...(opts.cursor ? { cursor: opts.cursor } : {}) }),
      signal: opts.signal,
      cache: "no-store",
    }, 2_000_000, opts.fetchImpl ?? fetch, 30_000);
    if (!response.ok) throw new Error(`AnyAPI X search failed (${response.status})`);
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { throw new Error(ANYAPI_SHAPE_ERROR); }
    opts.signal?.throwIfAborted();
    const output = isRecord(payload) && isRecord(payload.output) ? payload.output : undefined;
    const data = output && isRecord(output.data) ? output.data : undefined;
    const items = output?.found === false ? [] : data?.items;
    if (!Array.isArray(items) || !items.every(isRecord)) throw new Error(ANYAPI_SHAPE_ERROR);
    const records = items.map(item => {
      const posted = new Date(typeof item.createdUtc === "number" ? item.createdUtc * 1000 : NaN);
      return {
        ...item,
        author: item.authorUsername,
        ...(Number.isFinite(posted.getTime()) ? { createdAt: posted.toISOString() } : {}),
      };
    });
    const costUsd = isRecord(payload) && typeof payload.costUsd === "number"
      && Number.isFinite(payload.costUsd) && payload.costUsd >= 0 ? payload.costUsd : undefined;
    return {
      value: { records, cursor: typeof data?.nextCursor === "string" ? data.nextCursor : null },
      ...(costUsd === undefined ? {} : { costUsd }),
    };
  });
}
