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

beforeEach(() => {
  xSearch.mockReset();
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
