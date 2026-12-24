import type { CostContext } from "@/lib/costs/meter";
import type { AdapterEnv } from "@/lib/env";
import { fetchPublicText } from "@/lib/http/public-fetch";
import { PaidCallDeniedError, ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

/**
 * Monid free Reddit search (`sft` `/free/reddit/search`). Free calls share the
 * workspace allowance of 50 an hour and 200 a day, which Monid enforces.
 * Keyword matching is loose, so callers must filter for relevance.
 */
export const MONID_RUN_URL = "https://api.monid.ai/v1/run";
export const MONID_SEARCH_LIMIT = 10;
const POLL_ATTEMPTS = 40; // about a minute; Monid runs can take longer than one request

export type RedditHit = { id: string; title: string; body: string; author?: string; postedAt?: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string => typeof value === "string" ? value.trim() : "";

export function hasMonidKey(env: AdapterEnv = process.env): boolean {
  return Boolean(env.MONID_API_KEY?.trim());
}

export async function monidRedditSearch(query: string, opts: {
  env?: AdapterEnv;
  postedWithin: "yesterday" | "this-week" | "this-month";
  limit?: number;
  context?: CostContext;
  signal?: AbortSignal;
  gate?: PaidCallGate;
  pollMs?: number;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
}): Promise<RedditHit[]> {
  const env = opts.env ?? process.env;
  const key = env.MONID_API_KEY?.trim();
  if (!key) throw new Error("MONID_API_KEY is not configured");
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" };
  const call = async (url: string, init: RequestInit): Promise<Record<string, unknown>> => {
    const { response, text } = await fetchPublicText(url, { ...init, headers, signal: opts.signal, cache: "no-store" },
      2_000_000, opts.fetchImpl ?? fetch, 30_000);
    // A synchronous run mirrors the provider's status, and Reddit search answers 404 for no match.
    if (response.status === 404 && url === MONID_RUN_URL) return { status: "COMPLETED", output: { posts: [] } };
    if (!response.ok) throw new Error(`Monid Reddit search failed (${response.status})`);
    let payload: unknown;
    try { payload = JSON.parse(text); } catch { throw new Error("Invalid Monid response"); }
    if (!isRecord(payload)) throw new Error("Invalid Monid response");
    return payload;
  };
  const gate = opts.gate ?? ungatedPaidCall;
  return gate({
    context: opts.context ?? { sourceKey: "reddit" },
    provider: "monid",
    action: "reddit_search",
    estimateUsd: 0,
    signal: opts.signal,
  }, async () => {
    let run = await call(MONID_RUN_URL, {
      method: "POST",
      body: JSON.stringify({
        provider: "sft",
        endpoint: "/free/reddit/search",
        // Monid accepts only `body`, `queryParams` and `pathParams` here.
        input: { body: { query, sort: "new", postedWithin: opts.postedWithin, limit: Math.min(opts.limit ?? MONID_SEARCH_LIMIT, MONID_SEARCH_LIMIT) } },
      }),
    });
    for (let i = 0; i < POLL_ATTEMPTS && ["READY", "RUNNING", "STOPPING"].includes(str(run.status)) && str(run.runId); i++) {
      await new Promise(resolve => setTimeout(resolve, opts.pollMs ?? 1500));
      opts.signal?.throwIfAborted();
      run = await call(`${MONID_RUN_URL.replace(/\/run$/, "/runs")}/${encodeURIComponent(str(run.runId))}`, { method: "GET" });
    }
    opts.signal?.throwIfAborted();
    // A workspace control refused the run: do not route around it with a paid provider.
    if (run.status === "BLOCKED") throw new PaidCallDeniedError("Monid blocked the Reddit search", "monid");
    const upstream = isRecord(run.providerResponse) ? run.providerResponse.httpStatus : undefined;
    if (run.status === "COMPLETED" && upstream === 404) return { value: [], costUsd: 0 };
    if (typeof upstream === "number" && upstream >= 400) throw new Error(`Monid Reddit search failed (${upstream})`);
    const posts = isRecord(run.output) ? run.output.posts : undefined;
    if (run.status !== "COMPLETED" || !Array.isArray(posts)) throw new Error("Monid Reddit search did not complete");
    return { value: posts.filter(isRecord).map(toHit).filter(hit => hit !== undefined), costUsd: 0 };
  });
}

function authorHandle(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (isRecord(value)) return str(value.handle) || str(value.name);
  return "";
}

function toHit(row: Record<string, unknown>): RedditHit | undefined {
  const id = str(row.url).match(/\/comments\/([a-z0-9]+)/i)?.[1] ?? str(row.id).replace(/^t3_/, "");
  if (!/^[a-z0-9]+$/i.test(id)) return;
  const posted = new Date(str(row.postedAt));
  const author = authorHandle(row.author) || str(row.authorName) || str(row.username);
  return {
    id: id.toLowerCase(),
    title: str(row.title),
    body: str(row.text),
    ...(author ? { author } : {}),
    ...(Number.isFinite(posted.getTime()) ? { postedAt: posted.toISOString() } : {}),
  };
}
