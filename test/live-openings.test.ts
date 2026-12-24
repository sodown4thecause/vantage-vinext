import { describe, expect, it, vi } from "vitest";
import { liveXQuery } from "@/lib/collectors/relevance";
import { xCollector } from "@/lib/collectors/x";

const row = (id: string, text: string) => ({
  id, text, authorUsername: "builder", url: `https://x.com/builder/status/${id}`, createdUtc: 1798000000,
});
const rows = [
  row("1", "Launched my tool and have no users. How did you find your first users?"),
  row("2", "My first users tool thread https://t.co/abc"),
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
