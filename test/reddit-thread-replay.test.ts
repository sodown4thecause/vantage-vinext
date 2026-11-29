import { describe, expect, it } from "vitest";
import { runScan } from "@/lib/agents/scan";
import { InMemoryConversationStore, InMemoryRunStore } from "@/lib/agents/store";
import { canonicalUrl } from "@/lib/collectors/firecrawl-forum-sweep";
import type { ScanRequest } from "@/lib/agents/types";

const cleanComment = "https://old.reddit.com/r/webdev/comments/abc1/first_title/c123/";
const a = cleanComment + "?context=3&utm_source=fixture&opaque=discard#fragment";
const b = "https://www.reddit.com/r/webdev/comments/abc1/another_slug/?utm_source=fixture";
const other = "https://www.reddit.com/r/webdev/comments/abc2/another_post/";

describe("forum first scan and a later scan of the same threads", () => {
  it("keeps one ranked item per Reddit post and retains the evidence permalink", async () => {
    const conversations = new InMemoryConversationStore();
    const runs = new InMemoryRunStore();
    let urls = [a, b, other];
    const fetchImpl = async () => Response.json({ success: true, data: { web: urls.map(url => ({
      url, title: "Which dev tool should I choose?", description: "Comparing build tools.", date: "2026-11-28",
    })) } });
    const deps = { conversations, runs, profile: { keywords: ["dev tool"] },
      now: () => new Date("2026-11-29T00:00:00Z"), collectorDeps: { fetchImpl, env: { FIRECRAWL_API_KEY: "fixture", FIRECRAWL_CREDIT_USD: "0.001" } } };
    const request: ScanRequest = { operationId: "first", workspaceId: "fixture-workspace", sources: [{ collector: "firecrawl-forum-sweep", sourceId: "forums",
      config: { queries: ["dev tool"], packages: ["gtm-subreddits"], subreddits: ["webdev"] } }] };
    const first = await runScan(request, deps);
    expect(first.failures).toEqual([]);
    expect(first.scored).toBe(2);
    expect(first.ranked.find(r => r.conversation.url.endsWith("/abc1/"))?.conversation.provenance).toMatchObject({ sourceUrl: cleanComment });
    urls = [b];
    const replay = await runScan({ ...request, operationId: "next-day" }, deps);
    expect(replay.skipped).toBe(1);
    expect(replay.scored).toBe(0);
    expect(conversations.listRanked()).toHaveLength(2);
  });

  it("does not collapse unrelated sites or non-thread page links", () => {
    const url = "https://forum.example/r/test/comments/abc/x";
    expect(canonicalUrl(url)).toBe(url);
    expect(canonicalUrl("https://www.reddit.com/r/webdev/wiki/index")).toBe("https://www.reddit.com/r/webdev/wiki/index");
  });
});
