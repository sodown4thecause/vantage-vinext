import { describe, expect, it } from "vitest";
import { buildMorningDigest } from "@/lib/agents/digest";
import type { RankedConversation } from "@/lib/agents/types";
import { scoreConversation } from "@/lib/scoring/five-signals";

const NOW = Date.parse("2026-11-08T09:00:00.000Z");
const profile = { keywords: ["dev tools"] };

function ranked(url: string, title: string, postedAt = "2026-11-08T08:00:00.000Z"): RankedConversation {
  const conversation = {
    url,
    title,
    text: "How do I get dev tools recommendations? Comparing 3 options over 2 weeks in detail here.",
    postedAt,
    metrics: { likes: 2, replies: 3 },
    provenance: { provider: "firecrawl_search", sourceType: "web_search" as const, mocked: false },
  };
  return {
    conversation,
    score: scoreConversation(conversation, profile, { now: NOW }),
    operationId: "op-1",
    rankedAt: new Date(NOW).toISOString(),
  };
}

const window = { windowStart: "2026-11-07T09:00:00.000Z", windowEnd: "2026-11-08T09:00:00.000Z" };

describe("buildMorningDigest", () => {
  it("produces a DigestCard spec with ranked ThreadCards and a text summary", () => {
    const digest = buildMorningDigest({
      ...window,
      ranked: [ranked("https://a.example", "A"), ranked("https://b.example", "B")],
    });
    expect(digest.spec.type).toBe("DigestCard");
    expect(digest.spec.props.replyPolicy).toBe("expert-first");
    expect(digest.spec.props.threadCount).toBe(2);
    expect(digest.spec.props.windowStart).toBe(window.windowStart);
    expect(digest.spec.children).toHaveLength(2);
    const card = digest.spec.children[0]!;
    expect(card.type).toBe("ThreadCard");
    expect(card.props.signals).toHaveProperty("fit");
    expect(card.props.signals).toHaveProperty("intent");
    expect(card.props.rationale.length).toBe(5);
    expect(digest.text).toContain("2 conversations");
  });

  it("ranks by overall score and caps at maxItems", () => {
    const rows = Array.from({ length: 15 }, (_, i) =>
      ranked(`https://example.com/${i}`, `Thread ${i}`, `2026-11-08T0${i % 9}:00:00.000Z`));
    const digest = buildMorningDigest({ ...window, ranked: rows, maxItems: 5 });
    expect(digest.spec.children).toHaveLength(5);
    const overalls = digest.spec.children.map(c => c.props.overall);
    expect([...overalls].sort((a, b) => b - a)).toEqual(overalls);
  });

  it("attaches only KB-grounded drafts; ungrounded drafts are dropped", () => {
    const digest = buildMorningDigest({
      ...window,
      ranked: [ranked("https://a.example", "A"), ranked("https://b.example", "B")],
      drafts: [
        { url: "https://a.example", reply: "Grounded expert answer.", citations: ["kb:docs/positioning"] },
        { url: "https://b.example", reply: "Invented claim with no grounding.", citations: [] },
      ],
    });
    const a = digest.spec.children.find(c => c.props.url === "https://a.example")!;
    const b = digest.spec.children.find(c => c.props.url === "https://b.example")!;
    expect(a.props.draft?.citations).toEqual(["kb:docs/positioning"]);
    expect(b.props.draft).toBeUndefined();
    expect(digest.droppedDrafts).toEqual(["https://b.example"]);
  });

  it("handles the empty window without crashing", () => {
    const digest = buildMorningDigest({ ...window, ranked: [] });
    expect(digest.spec.children).toHaveLength(0);
    expect(digest.spec.props.threadCount).toBe(0);
    expect(digest.text).toContain("No new ranked conversations");
  });
});
