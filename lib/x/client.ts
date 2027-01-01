import fixture from "@/test/fixtures/x.json";
import type { CostContext } from "@/lib/costs/meter";
import type { AdapterEnv } from "@/lib/env";
import { numberField, stringField } from "@/lib/collectors/records";
import { ALEXANDRIA_SHAPE_ERROR, alexandriaXSearch } from "@/lib/firecrawl/alexandria";
import { hasFirecrawlApiKey } from "@/lib/firecrawl/search";
import { isPaidCallDenied, ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";
import { ANYAPI_SHAPE_ERROR, anyapiXSearch, hasAnyapiKey } from "@/lib/anyapi/client";
import { analyzeXPostSignificance } from "@/lib/x/gateway";

/** Provider-abstract post shape, exactly as the OpenNext repo's `lib/x/client.ts`. */
export type XPost = {
  id: string; text: string; url: string; author?: string; createdAt: string;
  likeCount: number; repostCount: number; replyCount: number;
  significance?: { score: number; reason: string };
};
export type XProvider = "anyapi" | "firecrawl_alexandria" | "fixture";
export type XFetchMeta = {
  provider: XProvider;
  gatewayMode?: "significance";
  gatewayStatus?: "completed" | "access_pending" | "failed";
  significanceModel?: string;
};
type XOptions = {
  query?: string; limit?: number; cursor?: string;
  ctx?: CostContext; signal?: AbortSignal; gate?: PaidCallGate;
  env?: AdapterEnv;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
};
const X_PROVIDER_SHAPE_ERROR = "X provider unavailable: response shape invalid";

function postLink(value: string): { url: string; id: string; author: string } | undefined {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port
      || !["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(url.hostname)) return;
    const match = url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)(?:\/|$)/);
    if (!match || match[1] === "i" || match[1] === "intent") return;
    return { url: `https://x.com/${match[1]}/status/${match[2]}`, author: match[1], id: match[2] };
  } catch { return; }
}

export function mapPosts(rows: Array<Record<string, unknown>>, limit: number): XPost[] {
  const posts: XPost[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const text = [row.text, row.full_text, row.tweet].find((value): value is string => typeof value === "string" && Boolean(value.trim()));
    const suppliedId = stringField(row, "id", "tweet_id", "status_id", "rest_id");
    const author = stringField(row, "author", "username", "screen_name", "handle")?.replace(/^@/, "");
    const suppliedUrl = stringField(row, "url", "permalink", "link");
    const link = suppliedUrl ? postLink(suppliedUrl) : suppliedId && /^\d+$/.test(suppliedId)
      && author && /^[A-Za-z0-9_]{1,15}$/.test(author) ? postLink(`https://x.com/${author}/status/${suppliedId}`) : undefined;
    const timestamp = stringField(row, "createdAt", "created_at", "date", "timestamp");
    if (!text || !link || !timestamp || (suppliedId && suppliedId !== link.id) || seen.has(link.id)) continue;
    const numeric = /^\d{10,13}$/.test(timestamp) ? Number(timestamp) : undefined;
    const date = numeric === undefined ? new Date(timestamp) : new Date(numeric < 1e12 ? numeric * 1000 : numeric);
    if (!Number.isFinite(date.getTime())) continue;
    posts.push({ id: link.id, text, url: link.url, author: link.author, createdAt: date.toISOString(),
      likeCount: numberField(row, "likeCount", "like_count", "likes", "favorite_count") ?? 0,
      repostCount: numberField(row, "repostCount", "repost_count", "retweetCount", "retweet_count", "retweets") ?? 0,
      replyCount: numberField(row, "replyCount", "reply_count", "replies") ?? 0 });
    seen.add(link.id);
    if (posts.length >= limit) break;
  }
  return posts;
}

function terminalFailure(error: unknown, signal?: AbortSignal): void {
  signal?.throwIfAborted();
  if (isPaidCallDenied(error) || (error instanceof Error && error.name === "AbortError")) throw error;
}

export async function fetchXPosts(opts?: XOptions): Promise<XPost[]> {
  return (await fetchXPostsWithMeta(opts)).posts;
}

/**
 * X provider ladder: AnyAPI `twitter.search` (through treg, or directly when only ANYAPI_API_KEY is set) ->
 * Firecrawl Alexandria X search (backup) -> fixture (explicit demo/test opt-in
 * only). Frequency comes from incremental cursors over a small query basket,
 * not bigger polls; every acquisition stays meterable through the gate seam.
 */
export async function fetchXPostsWithMeta(opts: XOptions = {}): Promise<{
  posts: XPost[]; meta: XFetchMeta; cursor: string | null;
}> {
  opts.signal?.throwIfAborted();
  const env = opts.env ?? process.env;
  const limit = opts.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new RangeError("X limit must be an integer from 1 to 50");
  const query = opts.query?.trim() || "AI developer tools";
  const gate = opts.gate ?? ungatedPaidCall;
  const context = opts.ctx ?? { sourceKey: "x" };
  const request = {
    ...(opts.cursor ? { cursor: opts.cursor } : {}),
    context,
    gate,
    env,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  };
  const ladder = [
    ...(hasAnyapiKey(env) ? [{ provider: "anyapi" as const, search: () => anyapiXSearch(query, request) }] : []),
    ...(hasFirecrawlApiKey(env)
      ? [{ provider: "firecrawl_alexandria" as const, search: () => alexandriaXSearch(query, request) }] : []),
  ];
  let acquired: { posts: XPost[]; cursor: string | null; provider: "anyapi" | "firecrawl_alexandria" } | undefined;

  for (const rung of ladder) {
    try {
      const result = await rung.search();
      const posts = mapPosts(result.records, limit);
      if (result.records.length && !posts.length) throw new Error(X_PROVIDER_SHAPE_ERROR);
      acquired = { posts, cursor: result.cursor, provider: rung.provider };
      break;
    } catch (error) {
      terminalFailure(error, opts.signal);
      // A shape change must be noticed, not papered over by the next provider.
      if (error instanceof Error && [X_PROVIDER_SHAPE_ERROR, ALEXANDRIA_SHAPE_ERROR, ANYAPI_SHAPE_ERROR].includes(error.message)) {
        throw new Error(X_PROVIDER_SHAPE_ERROR);
      }
    }
  }

  if (!acquired) {
    if (ladder.length) throw new Error("X provider unavailable");
    if (env.VANTAGE_DEMO_FIXTURES === "true" && env.NODE_ENV !== "production") {
      return { posts: (fixture.posts as XPost[]).slice(0, limit), meta: { provider: "fixture" }, cursor: null };
    }
    throw new Error("X access pending: set TREG_TOKEN, ANYAPI_API_KEY or FIRECRAWL_API_KEY");
  }

  const { posts, cursor } = acquired;
  const meta: XFetchMeta = { provider: acquired.provider };
  if (!posts.length || env.X_GATEWAY_EXPERIMENT_ENABLED !== "true") return { posts, meta, cursor };
  meta.gatewayMode = "significance";
  if (!env.AI_GATEWAY_API_KEY?.trim()) return { posts, meta: { ...meta, gatewayStatus: "access_pending" }, cursor };
  try {
    const result = await analyzeXPostSignificance(posts, { ...(opts.ctx ? { ctx: opts.ctx } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}), ...(opts.gate ? { gate: opts.gate } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), env });
    return { posts: result.posts, cursor,
      meta: { ...meta, gatewayStatus: "completed", significanceModel: result.model } };
  } catch (error) {
    terminalFailure(error, opts.signal);
    return { posts, cursor, meta: { ...meta, gatewayStatus: "failed" } };
  }
}
