import { beforeEach, describe, expect, it, vi } from "vitest";

const xSearch = vi.fn();

vi.mock("scavio", () => {
  class Scavio {
    x = { search: xSearch };
  }
  return { Scavio };
});

import upstreamFixture from "@/test/fixtures/x.json";
import { PaidCallDeniedError, type PaidCallGate } from "@/lib/providers/paid-call";
import { fetchXPosts, fetchXPostsWithMeta, type XPost } from "@/lib/x/client";
import { XProviderNotImplementedError } from "@/lib/x/scrape-creators";

const SCAVIO_ENV = { SCAVIO_API_KEY: "sk_test" };
const FIRECRAWL_ENV = { FIRECRAWL_API_KEY: "fc_test", FIRECRAWL_CREDIT_USD: "0.001" };

beforeEach(() => {
  xSearch.mockReset();
});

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
  id, text: `post ${id}`, username: "builder", url: `https://x.com/builder/status/${id}`,
  created_at: "2026-10-06T12:00:00Z", ...extra,
});

describe("X mapper (ported link validation + timestamp normalization + dedupe)", () => {
  it("maps scavio rows to the exact upstream XPost shape", async () => {
    xSearch.mockResolvedValue({ data: { results: [row("123", { like_count: 5, retweet_count: 2, reply_count: 1 })] } });
    const { posts, meta } = await fetchXPostsWithMeta({ query: "Brandwatch alternative", searchType: "Latest", env: SCAVIO_ENV });
    expect(meta.provider).toBe("scavio");
    expect(posts[0]).toEqual({ id: "123", text: "post 123", url: "https://x.com/builder/status/123",
      author: "builder", createdAt: "2026-10-06T12:00:00.000Z", likeCount: 5, repostCount: 2, replyCount: 1 });
    expect(xSearch).toHaveBeenCalledWith({ search: "Brandwatch alternative", search_type: "Latest", cursor: undefined });
  });

  it("builds links from numeric id + author, strips @, and normalizes second/millisecond timestamps", async () => {
    xSearch.mockResolvedValue({ data: { results: [
      { tweet_id: "124", full_text: "seconds", screen_name: "@ops", created_at: "1791000000", retweet_count: "2" },
      { id: "125", text: "millis", handle: "ops", url: "https://twitter.com/ops/status/125", timestamp: "1791000000000" },
    ] } });
    const { posts } = await fetchXPostsWithMeta({ env: SCAVIO_ENV });
    expect(posts[0]).toMatchObject({ id: "124", url: "https://x.com/ops/status/124", author: "ops",
      createdAt: new Date(1791000000 * 1000).toISOString(), repostCount: 2 });
    expect(posts[1]).toMatchObject({ id: "125", url: "https://x.com/ops/status/125",
      createdAt: new Date(1791000000000).toISOString() });
  });

  it("drops mismatched ids, invalid authors/hosts, missing fields and duplicates", async () => {
    xSearch.mockResolvedValue({ data: { results: [
      row("123"),
      { id: "999", text: "id mismatch", username: "builder", url: "https://x.com/builder/status/123", created_at: "2026-10-06T12:00:00Z" },
      row("124", { url: "https://x.com/i/status/124" }),
      row("125", { url: "https://evil.com/builder/status/125" }),
      row("126", { url: "https://x.com/builder/status/abc" }),
      row("127", { text: " " }),
      row("128", { created_at: "not a date" }),
      row("123", { url: "https://twitter.com/builder/status/123" }), // duplicate of the first
    ] } });
    const { posts } = await fetchXPostsWithMeta({ env: SCAVIO_ENV });
    expect(posts.map(p => p.id)).toEqual(["123"]);
  });

  it("fails closed on an unmapped response shape", async () => {
    xSearch.mockResolvedValue({ data: { results: [{ unexpected: true }] } });
    await expect(fetchXPostsWithMeta({ env: SCAVIO_ENV }))
      .rejects.toThrow("X provider unavailable: response shape invalid");
    xSearch.mockResolvedValue({ data: {} });
    await expect(fetchXPostsWithMeta({ env: SCAVIO_ENV }))
      .rejects.toThrow("X provider unavailable: response shape invalid");
  });

  it("surfaces the incremental next_cursor and validates the limit", async () => {
    xSearch.mockResolvedValue({ data: { results: [row("123")], next_cursor: "cur-1" } });
    const { cursor } = await fetchXPostsWithMeta({ env: SCAVIO_ENV });
    expect(cursor).toBe("cur-1");
    await expect(fetchXPostsWithMeta({ limit: 0, env: SCAVIO_ENV })).rejects.toThrow(RangeError);
    await expect(fetchXPostsWithMeta({ limit: 51, env: SCAVIO_ENV })).rejects.toThrow(RangeError);
    expect((await fetchXPosts({ env: SCAVIO_ENV })).length).toBe(1);
  });
});

describe("X provider ladder", () => {
  it("falls through a scavio outage to the scrape-creators seam (NotImplemented)", async () => {
    xSearch.mockRejectedValue(new Error("http 500"));
    await expect(fetchXPostsWithMeta({ env: SCAVIO_ENV })).rejects.toThrow("X provider unavailable");
  });

  it("exposes the scrape-creators fallback seam when it is the only configured provider", async () => {
    await expect(fetchXPostsWithMeta({ env: { SCRAPE_CREATORS_API_KEY: "sc_test" } }))
      .rejects.toThrow(XProviderNotImplementedError);
  });

  it("keeps paid-call denials terminal — no fallback, no retry", async () => {
    const gate: PaidCallGate = async () => { throw new PaidCallDeniedError("budget", "scavio"); };
    await expect(fetchXPostsWithMeta({ env: SCAVIO_ENV, gate })).rejects.toThrow(PaidCallDeniedError);
    expect(xSearch).not.toHaveBeenCalled();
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

describe("X Firecrawl Alexandria primary provider", () => {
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
    expect(xSearch).not.toHaveBeenCalled();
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

  it("falls back to Scavio when Firecrawl Alexandria fails and Scavio is configured", async () => {
    const { fetchImpl } = fakeFetch({ error: "boom" }, 500);
    xSearch.mockResolvedValue({ data: { results: [row("123")], next_cursor: "scav-cur" } });
    const { posts, meta, cursor } = await fetchXPostsWithMeta({
      env: { ...FIRECRAWL_ENV, SCAVIO_API_KEY: "sk_test" }, fetchImpl,
    });
    expect(meta).toEqual({ provider: "scavio" });
    expect(posts[0]?.id).toBe("123");
    expect(cursor).toBe("scav-cur");
    expect(xSearch).toHaveBeenCalledTimes(1);
  });

  it("throws unavailable when a configured Firecrawl provider fails without a fallback, never masking with fixtures", async () => {
    const { fetchImpl } = fakeFetch({ error: "boom" }, 500);
    await expect(fetchXPostsWithMeta({
      env: { ...FIRECRAWL_ENV, VANTAGE_DEMO_FIXTURES: "true", NODE_ENV: "development" },
      fetchImpl,
    })).rejects.toThrow("X provider unavailable");
  });

  it("fails closed on an invalid Firecrawl Alexandria shape without falling back to Scavio", async () => {
    const { fetchImpl } = fakeFetch({
      success: true,
      data: {
        alexandria: [{
          provider: "fiber-ai", capability: "x/search", creditsCost: 1,
          data: { output: { tweets: [{ bogus: true }] } },
        }],
      },
    });
    xSearch.mockResolvedValue({ data: { results: [row("123")] } });
    await expect(fetchXPostsWithMeta({
      env: { ...FIRECRAWL_ENV, SCAVIO_API_KEY: "sk_test" }, fetchImpl,
    })).rejects.toThrow("X provider unavailable: response shape invalid");
    expect(xSearch).not.toHaveBeenCalled();
  });

  it("keeps Firecrawl paid-call denials terminal — no fallback, no fetch", async () => {
    const { calls, fetchImpl } = fakeFetch(alexandriaPayload());
    const gate: PaidCallGate = async () => { throw new PaidCallDeniedError("budget", "firecrawl"); };
    await expect(fetchXPostsWithMeta({
      env: { ...FIRECRAWL_ENV, SCAVIO_API_KEY: "sk_test" }, fetchImpl, gate,
    })).rejects.toThrow(PaidCallDeniedError);
    expect(calls).toHaveLength(0);
    expect(xSearch).not.toHaveBeenCalled();
  });
});
