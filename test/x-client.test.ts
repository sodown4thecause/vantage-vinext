import { describe, expect, it, vi } from "vitest";

import upstreamFixture from "@/test/fixtures/x.json";
import { PaidCallDeniedError, type PaidCallGate } from "@/lib/providers/paid-call";
import { fetchXPosts, fetchXPostsWithMeta, type XPost } from "@/lib/x/client";

const ANYAPI_ENV = { ANYAPI_API_KEY: "aa_test" };
const FIRECRAWL_ENV = { FIRECRAWL_API_KEY: "fc_test", FIRECRAWL_CREDIT_USD: "0.001" };

function fakeFetch(payload: unknown, status = 200) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof payload === "string" ? payload : JSON.stringify(payload), { status });
  });
  return { calls, fetchImpl };
}

const fiberTweet = (id: string, extra: Record<string, unknown> = {}) => ({
  id, text: `alexandria post ${id}`, handle: "builder", displayName: "Builder",
  createdAt: "2026-10-06T12:00:00Z", likeCount: 7, replyCount: 2, retweetCount: 3,
  viewCount: 99, isRetweet: false, isReply: false, lang: "en", ...extra,
});

const alexandriaPayload = (tweets: unknown[] = [fiberTweet("456")], cursor = "alex-cur") => ({
  success: true,
  data: {
    alexandria: [{
      provider: "fiber-ai", capability: "x/search", creditsCost: 20,
      data: { output: { tweets, cursor } },
    }],
    creditsCost: 20,
  },
});

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, text: `post ${id}`, authorUsername: "builder", url: `https://x.com/builder/status/${id}`,
  createdUtc: 1791000000, ...extra,
});

const anyapi = (items: unknown[], nextCursor: string | null = null) =>
  ({ output: { found: true, data: { items, nextCursor } }, costUsd: 0.0004 });

describe("X mapper (link validation + timestamp normalization + dedupe)", () => {
  it("maps AnyAPI rows to the XPost shape and sends a capped request", async () => {
    const { calls, fetchImpl } = fakeFetch(anyapi([row("123", { likeCount: 5, retweetCount: 2, replyCount: 1 })], "cur-1"));
    const { posts, meta, cursor } = await fetchXPostsWithMeta({ query: "Brandwatch alternative", env: ANYAPI_ENV, fetchImpl });
    expect(meta).toEqual({ provider: "anyapi" });
    expect(cursor).toBe("cur-1");
    expect(posts[0]).toEqual({ id: "123", text: "post 123", url: "https://x.com/builder/status/123",
      author: "builder", createdAt: new Date(1791000000 * 1000).toISOString(), likeCount: 5, repostCount: 2, replyCount: 1 });
    expect(calls[0]?.url).toBe("https://api.getanyapi.com/v1/run/twitter.search?max_cost_usd=0.003");
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer aa_test");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ query: "Brandwatch alternative" });
    await fetchXPostsWithMeta({ cursor: "prev-cur", env: ANYAPI_ENV, fetchImpl });
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({ cursor: "prev-cur" });
  });

  it("drops mismatched ids, invalid authors/hosts, missing fields and duplicates", async () => {
    const { fetchImpl } = fakeFetch(anyapi([
      row("123"),
      row("999", { url: "https://x.com/builder/status/123" }),
      row("124", { url: "https://x.com/i/status/124" }),
      row("125", { url: "https://evil.com/builder/status/125" }),
      row("127", { text: " " }),
      row("128", { createdUtc: undefined }),
      row("123", { url: "https://twitter.com/builder/status/123" }),
    ]));
    const { posts } = await fetchXPostsWithMeta({ env: ANYAPI_ENV, fetchImpl });
    expect(posts.map(p => p.id)).toEqual(["123"]);
  });

  it("fails closed on an unmapped response shape", async () => {
    for (const payload of [anyapi([{ unexpected: true }]), { output: {} }]) {
      const { calls, fetchImpl } = fakeFetch(payload);
      await expect(fetchXPostsWithMeta({ env: { ...ANYAPI_ENV, ...FIRECRAWL_ENV }, fetchImpl }))
        .rejects.toThrow("X provider unavailable: response shape invalid");
      expect(calls).toHaveLength(1);
    }
  });

  it("treats found: false as no posts and validates the limit", async () => {
    const { fetchImpl } = fakeFetch({ output: { found: false, data: null } });
    expect(await fetchXPosts({ env: ANYAPI_ENV, fetchImpl })).toEqual([]);
    await expect(fetchXPostsWithMeta({ limit: 0, env: ANYAPI_ENV })).rejects.toThrow(RangeError);
    await expect(fetchXPostsWithMeta({ limit: 51, env: ANYAPI_ENV })).rejects.toThrow(RangeError);
  });
});

describe("X provider ladder", () => {
  it("falls back to Alexandria when AnyAPI fails", async () => {
    const alex = fakeFetch(alexandriaPayload());
    const hosts: string[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      hosts.push(new URL(url).hostname);
      return url.includes("getanyapi") ? new Response("boom", { status: 500 }) : alex.fetchImpl(url, init);
    };
    const { meta } = await fetchXPostsWithMeta({ env: { ...ANYAPI_ENV, ...FIRECRAWL_ENV }, fetchImpl });
    expect(hosts).toEqual(["api.getanyapi.com", "api.firecrawl.dev"]);
    expect(meta).toEqual({ provider: "firecrawl_alexandria" });
  });

  it("keeps paid-call denials terminal: no fallback, no fetch", async () => {
    const { calls, fetchImpl } = fakeFetch(anyapi([row("123")]));
    const gate: PaidCallGate = async () => { throw new PaidCallDeniedError("budget", "anyapi"); };
    await expect(fetchXPostsWithMeta({ env: { ...ANYAPI_ENV, ...FIRECRAWL_ENV }, fetchImpl, gate }))
      .rejects.toThrow(PaidCallDeniedError);
    expect(calls).toHaveLength(0);
  });

  it("uses the upstream fixture only with explicit non-production demo opt-in", async () => {
    const { posts, meta, cursor } = await fetchXPostsWithMeta({
      limit: 1, env: { VANTAGE_DEMO_FIXTURES: "true", NODE_ENV: "development" },
    });
    expect(meta).toEqual({ provider: "fixture" });
    expect(cursor).toBeNull();
    // Parity with the upstream test fixture, consumed verbatim.
    expect(posts).toEqual(upstreamFixture.posts.slice(0, 1) as XPost[]);
    expect(posts[0]).toMatchObject({ id: "x-fixture-1", author: "builder_jane", likeCount: 12 });
  });

  it("fails closed without credentials, and never serves fixtures in production", async () => {
    await expect(fetchXPostsWithMeta({ env: {} })).rejects.toThrow("X access pending");
    await expect(fetchXPostsWithMeta({ env: { VANTAGE_DEMO_FIXTURES: "true", NODE_ENV: "production" } }))
      .rejects.toThrow("X access pending");
  });
});

describe("X Firecrawl Alexandria backup provider", () => {
  it("prefers Firecrawl Alexandria when FIRECRAWL_API_KEY is present and maps Fiber AI tweets", async () => {
    const { calls, fetchImpl } = fakeFetch(alexandriaPayload());
    let seenCall: Parameters<PaidCallGate>[0] | undefined;
    const gate: PaidCallGate = async (call, work) => {
      seenCall = call;
      return (await work()).value;
    };
    const { posts, meta, cursor } = await fetchXPostsWithMeta({
      query: "social listening",
      ctx: { workspaceId: "ws-1", sourceKey: "x" },
      env: FIRECRAWL_ENV,
      fetchImpl,
      gate,
    });
    expect(meta).toEqual({ provider: "firecrawl_alexandria" });
    expect(cursor).toBe("alex-cur");
    expect(posts).toEqual([{
      id: "456", text: "alexandria post 456", url: "https://x.com/builder/status/456",
      author: "builder", createdAt: "2026-10-06T12:00:00.000Z",
      likeCount: 7, repostCount: 3, replyCount: 2,
    }]);
    expect(seenCall).toMatchObject({
      context: { workspaceId: "ws-1", sourceKey: "x" },
      provider: "firecrawl", action: "x_search", estimateUsd: 20 * 0.001,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.firecrawl.dev/v2/scrape");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer fc_test");
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body.alexandria[0]).toMatchObject({
      provider: "fiber-ai", capability: "x/search", options: { query: "social listening" },
    });
  });

  it("honours FIRECRAWL_X_PROVIDER and FIRECRAWL_X_CAPABILITY overrides", async () => {
    const { calls, fetchImpl } = fakeFetch(alexandriaPayload());
    await fetchXPostsWithMeta({
      env: { ...FIRECRAWL_ENV, FIRECRAWL_X_PROVIDER: "scrapecreators", FIRECRAWL_X_CAPABILITY: "x/search-alt" },
      fetchImpl,
    });
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body.alexandria[0]).toMatchObject({ provider: "scrapecreators", capability: "x/search-alt" });
  });

  it("dedupes and drops unmappable Fiber AI tweets", async () => {
    const { fetchImpl } = fakeFetch(alexandriaPayload([
      fiberTweet("456"),
      fiberTweet("456", { handle: "other" }),
      fiberTweet("789", { handle: "@ops" }),
      fiberTweet("790", { text: "   " }),
      fiberTweet("791", { createdAt: "not a date" }),
      fiberTweet("not-numeric", { handle: "builder", url: "https://evil.example/builder/status/1" }),
    ]));
    const { posts } = await fetchXPostsWithMeta({ env: FIRECRAWL_ENV, fetchImpl });
    expect(posts.map(p => p.id)).toEqual(["456", "789"]);
    expect(posts[1]?.url).toBe("https://x.com/ops/status/789");
    expect(posts[1]?.author).toBe("ops");
  });

  it("throws unavailable when a configured Firecrawl provider fails without a fallback, never masking with fixtures", async () => {
    const { fetchImpl } = fakeFetch({ error: "boom" }, 500);
    await expect(fetchXPostsWithMeta({
      env: { ...FIRECRAWL_ENV, VANTAGE_DEMO_FIXTURES: "true", NODE_ENV: "development" },
      fetchImpl,
    })).rejects.toThrow("X provider unavailable");
  });

  it("fails closed on an invalid Firecrawl Alexandria shape without trying another provider", async () => {
    const { fetchImpl } = fakeFetch({
      success: true,
      data: {
        alexandria: [{
          provider: "fiber-ai", capability: "x/search", creditsCost: 1,
          data: { output: { tweets: [{ bogus: true }] } },
        }],
      },
    });
    await expect(fetchXPostsWithMeta({
      env: FIRECRAWL_ENV, fetchImpl,
    })).rejects.toThrow("X provider unavailable: response shape invalid");
  });

  it("keeps Firecrawl paid-call denials terminal — no fallback, no fetch", async () => {
    const { calls, fetchImpl } = fakeFetch(alexandriaPayload());
    const gate: PaidCallGate = async () => { throw new PaidCallDeniedError("budget", "firecrawl"); };
    await expect(fetchXPostsWithMeta({
      env: FIRECRAWL_ENV, fetchImpl, gate,
    })).rejects.toThrow(PaidCallDeniedError);
    expect(calls).toHaveLength(0);
  });
});
