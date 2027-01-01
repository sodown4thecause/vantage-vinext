import { describe, expect, it, vi } from "vitest";

import { crawl4aiCollector } from "@/lib/collectors/crawl4ai";
import { canonicalUrl, firecrawlForumSweepCollector } from "@/lib/collectors/firecrawl-forum-sweep";
import { isNeverFetchUrl, isThreadPage, linkedInTitle } from "@/lib/collectors/thread-pages";
import { estimateForumSweepCredits } from "@/lib/firecrawl/forum-sweep";
import { DEV_FORUM_PACKAGE, LINKEDIN_PACKAGE } from "@/lib/firecrawl/forum-packages";
import { planQueue } from "@/lib/jobs/queue";
import { CAPPED_COLLECTORS, resolveWatchlist } from "@/lib/jobs/watchlist";
import { scoreConversation } from "@/lib/scoring/five-signals";

const env = { FIRECRAWL_API_KEY: "fc_test", FIRECRAWL_CREDIT_USD: "0.001" };
const WS = "00000000-0000-4000-8000-000000000085";
const ROW = { product: "p", audience: "a", competitors: [], topics: ['("how do I get" OR "how did you get") ("first users")'] };

const web = [
  { url: "https://uk.linkedin.com/posts/jane-doe_users-activity-1-ab?trk=public&rcm=x", title: "Jane Doe on LinkedIn: How we got users | LinkedIn", description: "We asked." },
  { url: "https://www.linkedin.com/company/acme", title: "Acme", description: "company" },
  { url: "https://www.linkedin.com/in/jane-doe", title: "Jane Doe", description: "profile" },
  { url: "https://github.com/acme/tool", title: "repo", description: "readme" },
  { url: "https://github.com/acme/tool/discussions/3", title: "How to get users", description: "d", date: "Dec 30, 2026" },
  { url: "https://dev.to/t/startup", title: "tag page", description: "tag" },
  { url: "https://dev.to/jane/first-users", title: "First users", description: "article" },
];

const sweep = async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response(JSON.stringify({ success: true, creditsUsed: 2, data: { web } }));
  });
  const result = await firecrawlForumSweepCollector.run(
    { workspaceId: WS, sourceId: "forums", config: { queries: ["first users"], packages: ["dev-forums", "linkedin-posts"] } },
    { fetchImpl, env },
  );
  return { calls, result };
};

describe("search results only", () => {
  it("searches by domain and never fetches a result page", async () => {
    const { calls } = await sweep();
    expect(calls.map(call => call.url)).toEqual(Array(2).fill("https://api.firecrawl.dev/v2/search"));
    expect(calls.map(call => call.body.includeDomains)).toEqual([DEV_FORUM_PACKAGE.includeDomains, ["linkedin.com"]]);
    expect(JSON.stringify(calls)).not.toContain("scrapeOptions");
  });

  it("keeps thread pages only and drops the author from LinkedIn titles and tracking from links", async () => {
    const { result } = await sweep();
    expect(result.conversations.map(c => c.url)).toEqual([
      "https://www.linkedin.com/posts/jane-doe_users-activity-1-ab",
      "https://github.com/acme/tool/discussions/3",
      "https://dev.to/jane/first-users",
    ]);
    expect(result.dropped).toBe(4);
    expect(result.conversations[0]).toMatchObject({ title: "How we got users", text: "We asked." });
    expect(result.conversations.every(c => c.author === undefined)).toBe(true);
  });

  it("does not invent a date: an undated result is isolated, not queued", async () => {
    const { result } = await sweep();
    expect(result.conversations[0]!.postedAt).toBeUndefined();
    const now = Date.parse("2026-12-31T00:00:00Z");
    const plan = planQueue(
      result.conversations.map(conversation => ({ conversation, operationId: "o", rankedAt: "",
        score: scoreConversation(conversation, { keywords: ["users"] }, { now }) })),
      { now, liveHours: 72, archivalDays: 30, maxItems: 20 },
    );
    expect(plan.items.map(i => i.url)).toEqual(["https://github.com/acme/tool/discussions/3"]);
    expect(plan.isolated.filter(i => i.reason === "unknown_timestamp")).toHaveLength(2);
  });

  it("never hands a LinkedIn URL to a page fetcher", async () => {
    for (const url of ["https://linkedin.com/posts/a_b", "https://de.linkedin.com/in/a", "https://LINKEDIN.com./x", "https://lnkd.in/abc"]) {
      expect(isNeverFetchUrl(url), url).toBe(true);
    }
    expect(isNeverFetchUrl("https://notlinkedin.com/a")).toBe(false);
    const fetchImpl = vi.fn(async () => new Response("{}"));
    const crawl = { workspaceId: WS, sourceId: "c", config: { urls: ["https://www.linkedin.com/posts/a_b"] } };
    await expect(crawl4aiCollector.run(crawl, { fetchImpl, env: { CRAWL4AI_MCP_URL: "https://c.test/mcp", CRAWL4AI_AUTH_TOKEN: "t" } }))
      .rejects.toThrow("LinkedIn pages are never fetched");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("names the thread pages and strips LinkedIn author titles", () => {
    expect(isThreadPage("https://github.com/acme/tool/pull/2")).toBe(true);
    expect(isThreadPage("https://github.com/acme/tool/issues")).toBe(false);
    for (const section of ["tags", "top", "latest", "api", "t"]) expect(isThreadPage(`https://dev.to/${section}/ai`), section).toBe(false);
    expect(isThreadPage("https://dev.to/jane/first-users-1a2b")).toBe(true);
    expect(isThreadPage("https://news.ycombinator.com/item?id=1")).toBe(true);
    expect(isThreadPage("https://www.linkedin.com/pulse/first-users-jane")).toBe(true);
    expect(linkedInTitle("How we got users | Jane Doe posted on the topic | LinkedIn")).toBe("How we got users");
    expect(linkedInTitle("First users | Jane Doe")).toBe("First users");
    expect(linkedInTitle("First users | Jane Doe | 12 comments | LinkedIn")).toBe("First users");
    expect(linkedInTitle("Jane Doe's Post - LinkedIn")).toBe("LinkedIn post");
    expect(linkedInTitle("Jane Doe on LinkedIn")).toBe("LinkedIn post");
  });

  it("leaves Reddit and other URLs canonical as before", () => {
    expect(canonicalUrl("https://old.reddit.com/r/a/comments/Ab1/t/?context=3")).toBe("https://www.reddit.com/comments/ab1/");
    expect(canonicalUrl("https://example.com/p?trk=1")).toBe("https://example.com/p?trk=1");
  });
});

describe("live scans", () => {
  const live = { ...env, CLIENT_ZERO_WORKSPACE_ID: WS, ANYAPI_API_KEY: "aa", TREG_TOKEN: "treg", NODE_ENV: "production" };

  it("add the forum sweep last, behind the daily cap, for Client Zero only", () => {
    const resolution = resolveWatchlist(ROW, live, WS);
    if (!resolution.ok) throw new Error("not ok");
    const sources = resolution.watchlist.sources;
    expect(sources.map(s => s.collector)).toEqual(["reddit", "x", "firecrawl-forum-sweep"]);
    expect(CAPPED_COLLECTORS).toContain("firecrawl-forum-sweep");
    expect(sources[2]!.config).toEqual({
      queries: ["first users"], packages: ["dev-forums", "linkedin-posts"], limit: 10, lookbackHours: 72,
    });
    expect(resolveWatchlist(ROW, live, crypto.randomUUID())).toMatchObject({ ok: false });
  });

  it("skip it without a key or a credit price", () => {
    for (const missing of [{ FIRECRAWL_API_KEY: "", TREG_TOKEN: "" }, { FIRECRAWL_CREDIT_USD: "" }]) {
      const resolution = resolveWatchlist(ROW, { ...live, ...missing }, WS);
      expect(resolution.ok && resolution.watchlist.sources.map(s => s.collector)).not.toContain("firecrawl-forum-sweep");
    }
  });

  it("cost 4 credits per topic", () => {
    const packages = [DEV_FORUM_PACKAGE, LINKEDIN_PACKAGE];
    expect(estimateForumSweepCredits({ queries: ["a"], packages, limit: 10 })).toBe(4);
    expect(estimateForumSweepCredits({ queries: ["a", "b", "c", "d", "e"], packages, limit: 10 })).toBe(20);
  });
});
