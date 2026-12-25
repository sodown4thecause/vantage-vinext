import { describe, expect, it } from "vitest";
import {
  AI_FORUM_PACKAGE, AI_SUBREDDITS, CLIENT_ZERO_DEVELOPER_SUBREDDITS,
  CLIENT_ZERO_SUBREDDIT_PACKAGE, DEFAULT_FORUM_PACKAGES, DEV_FORUM_PACKAGE,
  FORUM_PACKAGES_BY_ID, gtmSubredditPackage,
} from "@/lib/firecrawl/forum-packages";
import { estimateForumSweepCredits, forumSweepPlan } from "@/lib/firecrawl/forum-sweep";

describe("issue #10 domain packages", () => {
  it("has the dev forum package: HN, Stack Overflow, GitHub, dev.to", () => {
    expect(DEV_FORUM_PACKAGE.id).toBe("dev-forums");
    expect([...DEV_FORUM_PACKAGE.includeDomains].sort()).toEqual(
      ["news.ycombinator.com", "stackoverflow.com", "github.com", "dev.to"].sort(),
    );
  });

  it("has the AI forum package: OpenAI community, Hugging Face, LMArena + reddit.com for AI subreddits", () => {
    expect(AI_FORUM_PACKAGE.id).toBe("ai-forums");
    expect(AI_FORUM_PACKAGE.includeDomains).toEqual(
      ["community.openai.com", "huggingface.co", "lmarena.ai", "reddit.com"],
    );
    expect(AI_FORUM_PACKAGE.subreddits).toContain("LocalLLaMA");
    expect(AI_FORUM_PACKAGE.subreddits?.length).toBe(AI_SUBREDDITS.length);
  });

  it("builds the GTM subreddit sweep package from the tracked subreddit list", () => {
    const pack = gtmSubredditPackage(["r/SaaS", "LocalLLaMA", "/r/startups/", "LocalLLaMA"]);
    expect(pack.id).toBe("gtm-subreddits");
    expect(pack.includeDomains).toEqual(["reddit.com"]); // domain-scoped includeDomains
    expect(pack.subreddits).toEqual(["SaaS", "LocalLLaMA", "startups"]);
    expect(() => gtmSubredditPackage(["not a subreddit!!"])).toThrow("tracked subreddit");
    expect(() => gtmSubredditPackage([])).toThrow("tracked subreddit");
  });

  it("registers the default packages by id for collector config", () => {
    expect(DEFAULT_FORUM_PACKAGES.map(p => p.id)).toEqual(["dev-forums", "ai-forums"]);
    expect(FORUM_PACKAGES_BY_ID["dev-forums"]).toBe(DEV_FORUM_PACKAGE);
    expect(FORUM_PACKAGES_BY_ID["ai-forums"]).toBe(AI_FORUM_PACKAGE);
  });

  it("exposes the prioritized Client Zero developer subreddits package without changing defaults", () => {
    expect([...CLIENT_ZERO_DEVELOPER_SUBREDDITS]).toEqual([
      "nextjs",
      "webdev",
      "devops",
      "LocalLLaMA",
      "selfhosted",
      "CloudFlare",
      "vibecoding",
      "AI_Agents",
    ]);
    expect(CLIENT_ZERO_SUBREDDIT_PACKAGE.id).toBe("client-zero-dev-subreddits");
    expect(CLIENT_ZERO_SUBREDDIT_PACKAGE.includeDomains).toEqual(["reddit.com"]);
    expect(CLIENT_ZERO_SUBREDDIT_PACKAGE.subreddits).toEqual([
      ...CLIENT_ZERO_DEVELOPER_SUBREDDITS,
    ]);
    const plan = forumSweepPlan({
      queries: ["deploy"],
      packages: [CLIENT_ZERO_SUBREDDIT_PACKAGE],
    });
    expect(plan.map(s => s.query)).toEqual(
      CLIENT_ZERO_DEVELOPER_SUBREDDITS.map(sub => `deploy site:reddit.com/r/${sub}`),
    );
  });
});

describe("forum sweep plan + pre-run estimate", () => {
  it("expands reddit packages into one site:-qualified search per subreddit", () => {
    const plan = forumSweepPlan({ queries: ["AI tooling"], packages: [gtmSubredditPackage(["SaaS", "startups"])] });
    expect(plan.map(s => s.query)).toEqual([
      "AI tooling site:reddit.com/r/SaaS",
      "AI tooling site:reddit.com/r/startups",
    ]);
    expect(plan.every(s => s.packageId === "gtm-subreddits")).toBe(true);
    expect(plan.every(s => s.includeDomains.includes("reddit.com"))).toBe(true);
  });

  it("keeps one non-Reddit search alongside the Reddit-only subreddit searches", () => {
    const plan = forumSweepPlan({ queries: ["AI tooling"], packages: [AI_FORUM_PACKAGE] });
    expect(plan).toEqual([
      ...AI_SUBREDDITS.map(subreddit => ({
        packageId: "ai-forums", query: `AI tooling site:reddit.com/r/${subreddit}`,
        includeDomains: ["reddit.com"], subreddit,
      })),
      { packageId: "ai-forums", query: "AI tooling",
        includeDomains: ["community.openai.com", "huggingface.co", "lmarena.ai"] },
    ]);
  });

  it("runs one search per (package × query) for non-reddit packages and dedupes queries", () => {
    const plan = forumSweepPlan({ queries: ["a query", "a query"], packages: [DEV_FORUM_PACKAGE] });
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ packageId: "dev-forums", query: "a query",
      includeDomains: DEV_FORUM_PACKAGE.includeDomains });
  });

  it("estimates sweep credits at 2 per 10 results per search, before any network", () => {
    // Default packages: dev-forums (1) + ai-forums (5 subreddits + 1 non-Reddit) = 7 searches per query.
    expect(estimateForumSweepCredits({ queries: ["q"], limit: 10 })).toBe(14);
    expect(estimateForumSweepCredits({ queries: ["q"], limit: 20, packages: [DEV_FORUM_PACKAGE] })).toBe(4);
  });
});
