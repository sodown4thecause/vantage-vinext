import { describe, expect, it } from "vitest";
import { firecrawlForumSweepCollector } from "@/lib/collectors/firecrawl-forum-sweep";
import { DEV_FORUM_PACKAGE, gtmSubredditPackage } from "@/lib/firecrawl/forum-packages";
import { firecrawlForumSweep } from "@/lib/firecrawl/forum-sweep";

const env = { FIRECRAWL_API_KEY: "fc_test", FIRECRAWL_CREDIT_USD: "0.001" };

/** Fake Firecrawl keyed by the request query; no network in tests. */
function fakeFirecrawl(handler: (query: string) => { web: Array<Record<string, unknown>>; creditsUsed?: number } | Error) {
  const queries: string[] = [];
  const fetchImpl = async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    queries.push(body.query);
    const result = handler(body.query);
    if (result instanceof Error) return new Response("boom", { status: 500 });
    return new Response(JSON.stringify({ success: true, creditsUsed: result.creditsUsed ?? 2,
      data: { web: result.web } }), { status: 200 });
  };
  return { queries, fetchImpl };
}

const hit = (url: string, title = "t") => ({ url, title, description: `snippet for ${title}` });

describe("firecrawlForumSweep", () => {
  it("sweeps the plan, dedupes URLs across searches and sums metered usage", async () => {
    const { queries, fetchImpl } = fakeFirecrawl(query => query.includes("reddit.com")
      ? { web: [hit("https://www.reddit.com/r/SaaS/comments/1/a/"), hit("https://news.ycombinator.com/item?id=9")] }
      : { web: [hit("https://news.ycombinator.com/item?id=9"), hit("https://dev.to/x/y")] });
    const result = await firecrawlForumSweep(
      { queries: ["social listening"], packages: [DEV_FORUM_PACKAGE, gtmSubredditPackage(["SaaS"])], limit: 10 },
      { apiKey: "fc_test", creditUsd: 0.001, fetchImpl },
    );
    expect(queries).toEqual(["social listening", "social listening site:reddit.com/r/SaaS"]);
    expect(result.searches).toBe(2);
    expect(result.hits.map(h => h.url)).toEqual([
      "https://news.ycombinator.com/item?id=9", "https://dev.to/x/y", "https://www.reddit.com/r/SaaS/comments/1/a/",
    ]);
    expect(result.hits.map(h => h.packageId)).toEqual(["dev-forums", "dev-forums", "gtm-subreddits"]);
    expect(result.hits[2]?.subreddit).toBe("SaaS");
    expect(result.usage.creditsUsed).toBe(4);
    expect(result.usage.costUsd).toBeCloseTo(0.004);
    expect(result.failures).toEqual([]);
  });

  it("records per-search failures and keeps the rest of the sweep", async () => {
    const { fetchImpl } = fakeFirecrawl(query => query.includes("reddit.com")
      ? new Error("server down") : { web: [hit("https://dev.to/x/y")] });
    const result = await firecrawlForumSweep(
      { queries: ["q"], packages: [DEV_FORUM_PACKAGE, gtmSubredditPackage(["SaaS"])] },
      { apiKey: "fc_test", creditUsd: 0.001, fetchImpl },
    );
    expect(result.hits).toHaveLength(1);
    expect(result.failures).toEqual([{ packageId: "gtm-subreddits", query: "q site:reddit.com/r/SaaS",
      error: "Firecrawl search failed (500)" }]);
  });
});

describe("firecrawl-forum-sweep collector", () => {
  const ctx = (config: Record<string, unknown>) => ({ workspaceId: "ws-1", sourceId: "src-1", config });

  it("emits scorer-ready conversations with firecrawl provenance and canonical URLs", async () => {
    const { fetchImpl } = fakeFirecrawl(() => ({ web: [
      { ...hit("https://news.ycombinator.com/item?id=9&utm_source=x#frag", "HN"), date: "2026-11-06" },
    ] }));
    const result = await firecrawlForumSweepCollector.run(
      ctx({ queries: ["social listening"], packages: ["dev-forums"], limit: 5 }),
      { fetchImpl, env },
    );
    expect(result.conversations).toHaveLength(1);
    const conversation = result.conversations[0]!;
    expect(conversation.url).toBe("https://news.ycombinator.com/item?id=9");
    expect(conversation.title).toBe("HN");
    expect(conversation.text).toBe("snippet for HN");
    expect(conversation.postedAt).toBe("2026-11-06");
    expect(conversation.provenance).toEqual({ provider: "firecrawl_search", sourceType: "web_search",
      mocked: false, packageId: "dev-forums", query: "social listening" });
    expect(result.nextState?.cursor).toBeTruthy();
    expect(result.partial).toBeUndefined();
  });

  it("marks partial coverage when a package fails", async () => {
    const { fetchImpl } = fakeFirecrawl(query => query.includes("reddit.com")
      ? new Error("down") : { web: [hit("https://dev.to/x/y")] });
    const result = await firecrawlForumSweepCollector.run(
      ctx({ queries: ["tools"], packages: ["dev-forums", "gtm-subreddits"], subreddits: ["SaaS"] }),
      { fetchImpl, env },
    );
    expect(result.partial).toBe(true);
    expect(result.failures?.[0]).toContain("gtm-subreddits");
    expect(result.conversations).toHaveLength(1);
  });

  it("validates config: query required, known packages, GTM subreddit list", async () => {
    const { fetchImpl } = fakeFirecrawl(() => ({ web: [] }));
    await expect(firecrawlForumSweepCollector.run(ctx({}), { fetchImpl, env }))
      .rejects.toThrow("search phrase");
    await expect(firecrawlForumSweepCollector.run(ctx({ queries: ["tools"], packages: ["nope"] }), { fetchImpl, env }))
      .rejects.toThrow("Unknown forum package");
    await expect(firecrawlForumSweepCollector.run(ctx({ queries: ["tools"], packages: ["gtm-subreddits"] }), { fetchImpl, env }))
      .rejects.toThrow("tracked subreddit");
  });
});
