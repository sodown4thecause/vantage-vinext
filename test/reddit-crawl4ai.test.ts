import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redditCollector } from "@/lib/collectors/reddit";
import { PaidCallDeniedError, type PaidCallGate } from "@/lib/providers/paid-call";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const TREG = { TREG_TOKEN: "treg_secret", NODE_ENV: "test" };
const ctx = { workspaceId: "ws-1", sourceId: "src", config: { query: "mcp server", content: "snippet", unmetered: false } };

const TABS = "[Skip to main content](#main-content)\n\n [Posts](/search/?q=mcp+server&type=posts) [Communities](/search/?q=mcp+server&type=communities)\n\n";
const FOOTER = "\n\n \n\n-\n-\n-\n-\n-   [Reddit, Inc. © 2026. All rights reserved.](https://redditinc.com)\n\n Continue with Email \n";
const row = (id: string, title: string, sub = "dev") =>
  `## [${title}](/r/${sub}/comments/${id}/slug_${id}/)\n\n [r/${sub}](/r/${sub}/)\n\n · \n\n[${title}](/r/${sub}/comments/${id}/slug_${id}/)\n\n vote· comments \n\n`;
const listing = (...rows: string[]) => `${TABS}${rows.join("")}## Communities\n\n[mcp](/r/mcp/)\n\n### r/mcp${FOOTER}`;
const thread = (title: string, body: string, age = "2h ago") =>
  `[Skip to main content](#main-content)\n\n [Go to dev](https://www.reddit.com/r/dev/)\n\n • ${age}\n\n [u/solo_builder](https://www.reddit.com/user/solo_builder/)\n\n \n\n# ${title}\n\n[help](/r/dev/?f=flair_name%3A%22help%22) \n\n${body}${FOOTER}`;

function web(pages: { search: string; threads?: Record<string, string> }) {
  const urls: string[] = [];
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, init });
    const target = String(JSON.parse(String(init?.body)).url);
    urls.push(target);
    const id = /\/comments\/([a-z0-9]+)\//.exec(target)?.[1];
    const markdown = id ? pages.threads?.[id] : pages.search;
    if (markdown === undefined) return new Response(JSON.stringify({ message: "treg_secret blocked" }), { status: 403 });
    return new Response(JSON.stringify({ data: { ok: true, markdown }, usage: { credits: 0.38 } }), { status: 200 });
  });
  return { urls, requests, fetchImpl };
}

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

describe("reddit collector, Crawl4AI search through treg", () => {
  it("searches Reddit, reads each thread and keeps its text, author and age", async () => {
    const { urls, requests, fetchImpl } = web({
      search: listing(row("abc1", "\\[Help\\] My MCP server times out")),
      threads: { abc1: thread("\\[Help\\] My MCP server times out", "It stops after a minute.\n\nAny ideas?") },
    });
    const result = await redditCollector.run(ctx, { env: TREG, fetchImpl });
    expect(urls).toEqual([
      "https://www.reddit.com/search/?q=mcp+server&type=posts&sort=new&t=week",
      "https://www.reddit.com/r/dev/comments/abc1/slug_abc1/",
    ]);
    expect(requests[0]?.url).toBe("https://treg.to/call/crawl4ai.web.scrape");
    expect(new Headers(requests[0]?.init?.headers).get("X-Treg-Route-Max-Cost")).toBe("0.004");
    expect(result.conversations).toEqual([{
      url: "https://www.reddit.com/comments/abc1/", title: "[Help] My MCP server times out",
      text: "It stops after a minute.\n\nAny ideas?", author: "solo_builder", postedAt: "2026-12-31T10:00:00.000Z",
      provenance: { provider: "crawl4ai", sourceType: "reddit", mocked: false, query: "mcp server" },
    }]);
    expect(result.partial).toBeUndefined();
  });

  it("puts every page through the spend gate and settles what it cost", async () => {
    const settled: Array<[string, string, number, number | undefined]> = [];
    const gate: PaidCallGate = async (call, work) => {
      const outcome = await work();
      settled.push([call.provider, call.action, call.estimateUsd, outcome.costUsd]);
      return outcome.value;
    };
    const { fetchImpl } = web({ search: listing(row("abc1", "MCP server")), threads: { abc1: thread("MCP server", "x") } });
    await redditCollector.run(ctx, { env: TREG, fetchImpl, gate });
    expect(settled).toEqual([
      ["treg", "reddit_search", 0.004, 0.00038],
      ["treg", "reddit_thread", 0.004, 0.00038],
    ]);
  });

  it("stops at once when the cap denies a call", async () => {
    const { fetchImpl } = web({ search: "" });
    const gate: PaidCallGate = async () => { throw new PaidCallDeniedError("daily cap reached", "treg"); };
    await expect(redditCollector.run(ctx, { env: TREG, fetchImpl, gate })).rejects.toBeInstanceOf(PaidCallDeniedError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reads on-topic titles first and at most five threads a search", async () => {
    const off = Array.from({ length: 9 }, (_, i) => row(`off${i}`, `Flower game ${i}`));
    const threads = Object.fromEntries([...Array.from({ length: 9 }, (_, i) => `off${i}`), "hit1"].map(id => [id, thread(id, "text")]));
    const { urls, fetchImpl } = web({ search: listing(...off, row("hit1", "MCP server help")), threads });
    await redditCollector.run(ctx, { env: TREG, fetchImpl });
    expect(urls[1]).toContain("/comments/hit1/");
    expect(urls).toHaveLength(6);
  });

  it("drops off-topic, crypto and giveaway posts on a live scan", async () => {
    const { fetchImpl } = web({
      search: listing(row("abc1", "MCP server crypto airdrop"), row("abc2", "MCP server times out"), row("abc3", "Cooking")),
      threads: { abc1: thread("MCP server crypto airdrop", "x"), abc2: thread("MCP server times out", "on $PATH"), abc3: thread("Cooking", "x") },
    });
    const result = await redditCollector.run({ ...ctx, config: { ...ctx.config, openings: true } }, { env: TREG, fetchImpl });
    expect(result.conversations.map(c => c.url)).toEqual(["https://www.reddit.com/comments/abc2/"]);
    expect(result.dropped).toBe(2);
  });

  it("does not read the same thread twice across searches", async () => {
    const { urls, fetchImpl } = web({ search: listing(row("abc1", "MCP server")), threads: { abc1: thread("MCP server", "x") } });
    await redditCollector.run({ ...ctx, config: { ...ctx.config, query: undefined, queries: ["mcp server", "mcp"] } }, { env: TREG, fetchImpl });
    expect(urls.filter(url => url.includes("/comments/"))).toHaveLength(1);
  });

  it("still asks the next provider when every thread found already failed", async () => {
    const { fetchImpl } = web({ search: listing(row("abc1", "MCP server")) });
    let searches = 0;
    const both = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/crawl4ai.web.scrape")) return fetchImpl(url, init);
      searches += 1;
      return new Response(JSON.stringify({ success: true, data: { alexandria: [{ provider: "scrapecreators", capability: "reddit/search-posts", creditsCost: 1, data: { posts: [] } }] } }));
    });
    await redditCollector.run({ ...ctx, config: { ...ctx.config, query: undefined, queries: ["mcp server", "mcp"] } }, { env: TREG, fetchImpl: both });
    expect(searches).toBe(2);
  });

  it("pays once for a thread the first topic turned down, and still offers it to the next", async () => {
    const { urls, fetchImpl } = web({ search: listing(row("abc1", "Postgres backups")), threads: { abc1: thread("Postgres backups", "x") } });
    const result = await redditCollector.run(
      { ...ctx, config: { ...ctx.config, query: undefined, queries: ["mcp server", "postgres backups"], openings: true } }, { env: TREG, fetchImpl });
    expect(urls.filter(url => url.includes("/comments/"))).toHaveLength(1);
    expect(result.conversations).toHaveLength(1);
  });

  it("treats an empty result page as empty, and an unreadable one as a failure", async () => {
    const empty = await redditCollector.run(ctx, { env: TREG, fetchImpl: web({ search: listing() }).fetchImpl });
    expect(empty.conversations).toEqual([]);
    expect(empty.failures ?? []).toEqual([]);
    const blocked = await redditCollector.run(ctx, { env: TREG, fetchImpl: web({ search: "Please wait for verification" }).fetchImpl });
    expect(blocked.failures?.[0]).toBe("crawl4ai: Unreadable Reddit search page");
  });

  it("falls back to Firecrawl when no thread can be read, and never leaks the key", async () => {
    const { fetchImpl } = web({ search: listing(row("abc1", "MCP server"), row("abc2", "MCP server two"), row("abc3", "MCP server three")) });
    const calls: string[] = [];
    const both = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.endsWith("/crawl4ai.web.scrape")) return fetchImpl(url, init);
      return new Response(JSON.stringify({ success: true, data: { alexandria: [{
        provider: "scrapecreators", capability: "reddit/search-posts", creditsCost: 1,
        data: { posts: [{ id: "xyz9", title: "MCP server auth", selftext: "how", created_utc: 1797000000 }] },
      }] } }));
    });
    const result = await redditCollector.run(ctx, { env: TREG, fetchImpl: both });
    // One search, then two refusals in a row are enough to stop asking.
    expect(calls.filter(url => url.endsWith("/crawl4ai.web.scrape"))).toHaveLength(3);
    expect(calls.at(-1)).toMatch(/^https:\/\/treg\.to\/call\/https:\/\/api\.firecrawl\.dev\//);
    expect(result.conversations[0]?.provenance.provider).toBe("firecrawl_alexandria");
    // Each refusal is recorded, then the reason the search moved on.
    expect(result.failures).toEqual([
      expect.stringMatching(/abc1.*\(403\)$/), expect.stringMatching(/abc2.*\(403\)$/), "crawl4ai: No Reddit thread could be read",
    ]);
    expect(JSON.stringify(result)).not.toContain("_secret");
  });

  it("never sends a Reddit search to AnyAPI", async () => {
    const fetchImpl = vi.fn(async (_url: string) => new Response("{}", { status: 500 }));
    await redditCollector.run(ctx, { env: { ANYAPI_API_KEY: "aa", FIRECRAWL_API_KEY: "fc", NODE_ENV: "test" }, fetchImpl });
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes("getanyapi"))).toBe(false);
  });
});
