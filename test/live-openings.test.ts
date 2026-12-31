import { describe, expect, it, vi } from "vitest";
import { liveXQuery, mentionsQuery, plainQuery, redditQuery, queryTerms } from "@/lib/collectors/relevance";
import { redditCollector } from "@/lib/collectors/reddit";
import { xCollector } from "@/lib/collectors/x";

const row = (id: string, text: string) => ({
  id, text, authorUsername: "builder", url: `https://x.com/builder/status/${id}`, createdUtc: 1798000000,
});
const rows = [
  row("1", "Launched my tool and have no users. How did you find your first users?"),
  row("2", "My first users tool https://t.co/abc is live, try it"),
  row("3", "Airdrop: first users of our tool get $MOON"),
  row("4", "A post about cooking"),
  row("6", "first users tool, see www.example.com"),
  row("5", `first users tool ${"essay ".repeat(300)}`),
];

describe("live X search for openings", () => {
  it("asks X to leave out links, replies and giveaways", () => {
    expect(liveXQuery("first users tool"))
      .toBe("first users tool -filter:links -filter:replies -giveaway -airdrop -crypto lang:en");
  });

  it("keeps only on-topic posts without links, spam or essays, and counts the rest", async () => {
    let sent = "";
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body)).query;
      return new Response(JSON.stringify({ output: { found: true, data: { items: rows } } }));
    });
    const result = await xCollector.run(
      { workspaceId: "ws-1", sourceId: "x-1", config: { query: "first users tool", openings: true } },
      { env: { ANYAPI_API_KEY: "aa_test", NODE_ENV: "test" }, fetchImpl },
    );
    expect(sent).toBe(liveXQuery("first users tool"));
    expect(result.conversations.map(c => c.url)).toEqual(["https://x.com/builder/status/1"]);
    expect(result.conversations[0]?.provenance.query).toBe("first users tool");
    expect(result.dropped).toBe(5);
  });
});

describe("topics with alternatives", () => {
  const topic = '("how did you get" OR "how do I get") ("first users" OR "first customers")';

  it("needs one alternative from every group", () => {
    expect(mentionsQuery(topic, "Founders, how did you get your first customers?")).toBe(true);
    expect(mentionsQuery(topic, "How do I get\nmy first users?")).toBe(true);
    expect(mentionsQuery(topic, "My first users love it")).toBe(false);
  });

  it("searches Reddit with the whole topic and holds results to it", async () => {
    let sent = "";
    const pages: Record<string, string> = { abc1: "How did you get your first users?", abc2: "My first users love it" };
    const result = await redditCollector.run(
      { workspaceId: "ws-1", sourceId: "reddit", config: { queries: [topic], content: "snippet", unmetered: false, openings: true } },
      { env: { TREG_TOKEN: "treg_test", NODE_ENV: "test" }, fetchImpl: async (_url: string, init?: RequestInit) => {
        const url = new URL(JSON.parse(String(init?.body)).url);
        const id = /\/comments\/(\w+)\//.exec(url.pathname)?.[1];
        if (!id) sent = url.searchParams.get("q") ?? "";
        const markdown = id ? `# ${pages[id]}` : Object.entries(pages).map(([key, title]) => `## [${title}](/r/dev/comments/${key}/slug/)`).join("\n\n");
        return new Response(JSON.stringify({ data: { ok: true, markdown } }));
      } },
    );
    expect(sent).toBe('("how did you get" OR "how do I get") AND ("first users" OR "first customers")');
    expect(redditQuery("first users tool")).toBe("first users tool");
    expect(result.conversations.map(c => c.url)).toEqual(["https://www.reddit.com/comments/abc1/"]);
    expect(result.dropped).toBe(1);
  });

  it("asks for plain words and ranks on every phrase", () => {
    expect(plainQuery(topic)).toBe("first users");
    expect(plainQuery("first users tool")).toBe("first users tool");
    expect(queryTerms("go-to-market AI")).toEqual(["go-to-market AI"]);
    expect(mentionsQuery("AI UX", "I use AI for UX")).toBe(true);
    expect(queryTerms(topic)).toEqual(["how did you get", "how do I get", "first users", "first customers"]);
  });

  it("does not treat an attached picture as a link post", async () => {
    const result = await xCollector.run(
      { workspaceId: "ws-1", sourceId: "x-1", config: { query: topic, openings: true } },
      { env: { ANYAPI_API_KEY: "aa_test", NODE_ENV: "test" }, fetchImpl: async () => new Response(JSON.stringify({ output: { found: true, data: { items: [
        row("7", "How did you get your first users? https://t.co/O2JbyVOrsO"),
      ] } } })) },
    );
    expect(result.conversations).toHaveLength(1);
  });
});
