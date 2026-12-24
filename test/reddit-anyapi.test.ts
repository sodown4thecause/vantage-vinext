import { describe, expect, it, vi } from "vitest";
import { redditCollector } from "@/lib/collectors/reddit";

const ENV = { ANYAPI_API_KEY: "aa_secret", FIRECRAWL_API_KEY: "fc_secret", NODE_ENV: "test" };
const ONLY_ANYAPI = { ANYAPI_API_KEY: "aa_secret", NODE_ENV: "test" };
const ctx = { workspaceId: "ws-1", sourceId: "src", config: { query: "mcp server", content: "snippet" } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const post = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, title, selftext: "body", author: "solo_builder", createdUtc: 1798106400,
  permalink: `/r/dev/comments/${id}/slug/`, url: "https://example.com/link", ...extra,
});
const posts = (...rows: unknown[]) => json({ output: { found: true, data: { posts: rows, nextCursor: null } }, costUsd: 0.00035 });

describe("reddit collector, AnyAPI with Alexandria backup", () => {
  it("searches the newest posts under a price ceiling and drops those that miss the query", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return posts(post("abc1", "My MCP server times out"), post("abc2", "Unrelated cooking post", { selftext: "" }));
    });
    const result = await redditCollector.run({ ...ctx, config: { ...ctx.config, openings: true } }, { env: ENV, fetchImpl });
    expect(calls.map(c => c.url)).toEqual(["https://api.getanyapi.com/v1/run/reddit.search?max_cost_usd=0.0012"]);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ query: "mcp server", sort: "new", timeframe: "week", pages: 1 });
    expect(result.conversations).toEqual([expect.objectContaining({
      url: "https://www.reddit.com/comments/abc1/", text: "body", author: "solo_builder",
      postedAt: "2026-12-24T10:00:00.000Z",
      provenance: { provider: "anyapi", sourceType: "reddit", mocked: false, query: "mcp server" },
    })]);
  });

  it("treats a search with no match as empty, not a failure", async () => {
    const fetchImpl = vi.fn(async () => json({ output: { found: false, data: null }, costUsd: 0.00035 }));
    const result = await redditCollector.run(ctx, { env: ONLY_ANYAPI, fetchImpl });
    expect(result.conversations).toEqual([]);
    expect(result.failures ?? []).toEqual([]);
  });

  it("drops crypto and giveaway posts on a live scan", async () => {
    const fetchImpl = vi.fn(async () => posts(
      post("abc1", "MCP server crypto airdrop"), post("abc2", "MCP server times out on $PATH"),
      post("abc3", "MCP server giveaway"), post("abc4", "Unrelated cooking post"),
    ));
    const result = await redditCollector.run({ ...ctx, config: { ...ctx.config, openings: true } }, { env: ONLY_ANYAPI, fetchImpl });
    expect(result.conversations.map(c => c.url)).toEqual(["https://www.reddit.com/comments/abc2/"]);
    expect(result.dropped).toBe(3);
  });

  it("uses Alexandria when AnyAPI fails, and records why", async () => {
    const fetchImpl = vi.fn(async (url: string) => url.includes("getanyapi")
      ? json({ error: "insufficient balance" }, 402)
      : json({ success: true, data: { alexandria: [{
        provider: "scrapecreators", capability: "reddit/search-posts", creditsCost: 1,
        data: { posts: [{ id: "xyz9", title: "MCP server auth", selftext: "how", created_utc: 1797000000 }] },
      }] } }));
    const result = await redditCollector.run(ctx, { env: ENV, fetchImpl });
    expect(result.partial).toBe(true);
    expect(result.failures).toEqual(["anyapi: AnyAPI Reddit search failed (402)"]);
    expect(result.conversations[0]?.provenance.provider).toBe("firecrawl_alexandria");
    expect(JSON.stringify(result)).not.toContain("_secret");
  });
});
