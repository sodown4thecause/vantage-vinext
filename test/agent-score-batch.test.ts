import { describe, expect, it } from "vitest";
import { scoreConversationBatch } from "@/lib/agents/score-batch";
import { InMemoryConversationStore } from "@/lib/agents/store";
import type { CollectedConversation } from "@/lib/collectors/types";

const profile = { keywords: ["dev tools"] };
const at = "2026-11-08T09:00:00.000Z";

function conversation(url = "https://a.example"): CollectedConversation {
  return {
    url,
    title: "Looking for dev tools recommendations",
    text: "I compared 3 dev tools providers over 2 weeks. Which would you recommend?",
    postedAt: "2026-11-08T08:00:00.000Z",
    metrics: { likes: 3, replies: 2 },
    provenance: { provider: "fixture", sourceType: "web_search", mocked: true },
  };
}

describe("FiveSignalScorerAgent scoreBatch core", () => {
  it("returns original same-operation rows when an RPC/checkpoint is retried", () => {
    const store = new InMemoryConversationStore();
    const input = [conversation(), conversation("https://b.example")];
    const context = { operationId: "op-1", sourceId: "forums", workspaceId: "ws-1", now: at };
    const first = scoreConversationBatch(input, store, profile, context);
    const retry = scoreConversationBatch(input, store, profile, context);
    expect(retry).toEqual(first);
    expect(retry).toMatchObject({ scored: 2, skipped: 0 });
    expect(retry.ranked.every(row => row.operationId === "op-1")).toBe(true);
    expect(store.listRanked(null)).toHaveLength(2);
  });

  it("skips another operation's current-version rows rather than returning them", () => {
    const store = new InMemoryConversationStore();
    scoreConversationBatch([conversation()], store, profile, {
      operationId: "op-1", sourceId: "forums", now: at,
    });
    const next = scoreConversationBatch([conversation()], store, profile, {
      operationId: "op-2", sourceId: "forums", now: at,
    });
    expect(next).toEqual({ scored: 0, skipped: 1, ranked: [] });
    expect(store.getRanked("https://a.example")!.operationId).toBe("op-1");
  });

  it("dedupes a direct batch and stamps the caller's workspace/source cost context time", () => {
    const store = new InMemoryConversationStore();
    const result = scoreConversationBatch([conversation(), conversation()], store, profile, {
      operationId: "op-1", sourceId: "forums", workspaceId: "ws-1", now: at,
    });
    expect(result.scored).toBe(1);
    expect(result.ranked[0]!.rankedAt).toBe(at);
    expect(store.listRanked(null)).toHaveLength(1);
  });
});
