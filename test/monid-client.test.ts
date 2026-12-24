import { describe, expect, it, vi } from "vitest";
import { redditCollector } from "@/lib/collectors/reddit";

const ENV = { MONID_API_KEY: "mo_secret", FIRECRAWL_API_KEY: "fc_secret", NODE_ENV: "test" };
const ctx = { workspaceId: "ws-1", sourceId: "src", config: { query: "mcp server", content: "snippet" } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const post = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, url: `https://www.reddit.com/r/dev/comments/${id}/slug/`, title, text: "body", author: "solo_builder",
  postedAt: "2026-12-23T10:00:00Z", ...extra,
});

describe("reddit collector, Monid with Alexandria backup", () => {
  it("polls a running Monid search and drops posts that do not mention the query", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith("/v1/run") ? json({ runId: "r1", status: "RUNNING" }, 202) : json({
        runId: "r1", status: "COMPLETED",
        output: { posts: [post("abc1", "My MCP server times out"), post("abc2", "Unrelated cooking post")] },
      });
    });
    const result = await redditCollector.run(ctx, { env: ENV, fetchImpl });
    expect(calls.map(c => c.url)).toEqual(["https://api.monid.ai/v1/run", "https://api.monid.ai/v1/runs/r1"]);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      provider: "sft", endpoint: "/free/reddit/search",
      input: { body: { query: "mcp server", sort: "new", postedWithin: "this-week", limit: 10 } },
    });
    expect(result.conversations).toEqual([expect.objectContaining({
      url: "https://www.reddit.com/comments/abc1/", text: "body", author: "solo_builder",
      postedAt: "2026-12-23T10:00:00.000Z",
      provenance: { provider: "monid", sourceType: "reddit", mocked: false, query: "mcp server" },
    })]);
  });

  it.each(["authorName", "username"])("reads the %s author alias", async (field) => {
    const fetchImpl = vi.fn(async (url: string) => url.endsWith("/v1/run")
      ? json({ status: "COMPLETED", output: { posts: [post("abc7", "MCP server help", { author: undefined, [field]: "builder_two" })] } })
      : json({ status: "COMPLETED", output: { posts: [] } }));
    const result = await redditCollector.run(ctx, { env: ENV, fetchImpl });
    expect(result.conversations[0]?.author).toBe("builder_two");
  });

  it("reads the Monid author object handle", async () => {
    const fetchImpl = vi.fn(async (url: string) => url.endsWith("/v1/run")
      ? json({ status: "COMPLETED", output: { posts: [post("abc8", "MCP server help", { author: { handle: "builder_handle" } })] } })
      : json({ status: "COMPLETED", output: { posts: [] } }));
    const result = await redditCollector.run(ctx, { env: ENV, fetchImpl });
    expect(result.conversations[0]?.author).toBe("builder_handle");
  });

  it.each([200, 404])("treats a no-match 404 (HTTP %i) as an empty search, not a failure", async (status) => {
    const fetchImpl = vi.fn(async () => json({ status: "COMPLETED", providerResponse: { httpStatus: 404 } }, status));
    const result = await redditCollector.run(ctx, { env: { MONID_API_KEY: "mo_secret", NODE_ENV: "test" }, fetchImpl });
    expect(result.conversations).toEqual([]);
    expect(result.failures ?? []).toEqual([]);
  });

  it("drops crypto and giveaway posts on a live scan", async () => {
    const fetchImpl = vi.fn(async () => json({ status: "COMPLETED", output: { posts: [
      post("abc1", "MCP server crypto airdrop"), post("abc2", "MCP server times out on $PATH"),
      post("abc3", "MCP server giveaway"), post("abc4", "Unrelated cooking post"),
    ] } }));
    const result = await redditCollector.run({ ...ctx, config: { ...ctx.config, openings: true } },
      { env: { MONID_API_KEY: "mo_secret", NODE_ENV: "test" }, fetchImpl });
    expect(result.conversations.map(c => c.url)).toEqual(["https://www.reddit.com/comments/abc2/"]);
    expect(result.dropped).toBe(3);
  });

  it("uses Alexandria when Monid is rate limited, and records why", async () => {
    const fetchImpl = vi.fn(async (url: string) => url.includes("monid")
      ? json({ error: "rate limited" }, 429)
      : json({ success: true, data: { alexandria: [{
        provider: "scrapecreators", capability: "reddit/search-posts", creditsCost: 1,
        data: { posts: [{ id: "xyz9", title: "MCP server auth", selftext: "how", created_utc: 1797000000 }] },
      }] } }));
    const result = await redditCollector.run(ctx, { env: ENV, fetchImpl });
    expect(result.partial).toBe(true);
    expect(result.failures).toEqual(["monid: Monid Reddit search failed (429)"]);
    expect(result.conversations[0]?.url).toBe("https://www.reddit.com/comments/xyz9/");
    expect(result.conversations[0]?.provenance.provider).toBe("firecrawl_alexandria");
    expect(JSON.stringify(result)).not.toContain("_secret");
  });
});
