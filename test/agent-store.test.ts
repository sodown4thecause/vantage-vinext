import { describe, expect, it } from "vitest";
import { InMemoryConversationStore, SqliteConversationStore } from "@/lib/agents/store";
import type { RankedConversation } from "@/lib/agents/types";

const ranked = (): RankedConversation => ({
  conversation: {
    url: "https://www.reddit.com/comments/abc1/",
    title: "MCP server times out",
    text: "body",
    author: "solo_builder",
    postedAt: "2026-12-23T10:00:00.000Z",
    provenance: { provider: "anyapi", sourceType: "reddit", mocked: false, query: "mcp server" },
  },
  operationId: "op-1",
  rankedAt: "2026-12-23T10:01:00.000Z",
  score: {
    signals: Object.fromEntries(["fit", "intent", "evidence", "momentum", "timing"]
      .map((name) => [name, { score: 0.5, rationale: "because" }])) as RankedConversation["score"]["signals"],
    overall: 0.5,
    draftable: true,
    scorerVersion: "five-signals/1.0.0",
  },
});

describe("conversation stores", () => {
  it("drops transient author handles before persisting", () => {
    const memory = new InMemoryConversationStore();
    memory.upsertRanked(ranked());
    expect(memory.listRanked()[0]?.conversation).not.toHaveProperty("author");

    let payload = "";
    const sql = {
      exec(_query: string, ...bindings: unknown[]) {
        payload = String(bindings.at(-1));
        return { toArray: () => [] };
      },
    };
    new SqliteConversationStore(sql).upsertRanked(ranked());
    expect(JSON.parse(payload).conversation).not.toHaveProperty("author");
  });
});
