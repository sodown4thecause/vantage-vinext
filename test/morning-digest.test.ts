import { describe, expect, it } from "vitest";
import { buildMorningDigest, draftContainsLink } from "@/lib/agents/digest";
import type { RankedConversation } from "@/lib/agents/types";
import { scoreConversation } from "@/lib/scoring/five-signals";

const NOW = Date.parse("2026-11-08T09:00:00.000Z");
const profile = { keywords: ["dev tools"] };

function ranked(url: string, title: string, postedAt?: string): RankedConversation {
  const conversation = {
    url,
    title,
    text: "How do I get dev tools recommendations? Comparing 3 options over 2 weeks in detail here.",
    ...(postedAt !== undefined ? { postedAt } : {}),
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
  it("produces ranked ThreadCards and reports the actual filtered window", () => {
    const digest = buildMorningDigest({
      ...window,
      ranked: [ranked("https://a.example", "A", "2026-11-08T08:00:00.000Z"), ranked("https://b.example", "B", "2026-11-08T08:00:00.000Z")],
    });
    expect(digest.spec.type).toBe("DigestCard");
    expect(digest.spec.props).toMatchObject({
      replyPolicy: "expert-first",
      threadCount: 2,
      windowStart: window.windowStart,
      windowEnd: window.windowEnd,
    });
    expect(digest.spec.children[0]!.props.signals).toHaveProperty("fit");
    expect(digest.spec.children[0]!.props.rationale).toHaveLength(5);
    expect(digest.text).toContain("2026-11-07T09:00:00.000Z");
    expect(digest.text).toContain("2 conversations");
  });

  it("filters by postedAt with start-inclusive/end-exclusive boundaries", () => {
    const rows = [
      ranked("https://start.example", "start", window.windowStart),
      ranked("https://inside.example", "inside", "2026-11-08T08:59:59.999Z"),
      ranked("https://end.example", "end", window.windowEnd),
      ranked("https://old.example", "old", "2026-11-01T08:00:00.000Z"),
      ranked("https://future.example", "future", "2026-11-09T08:00:00.000Z"),
      ranked("https://missing.example", "missing"),
      ranked("https://invalid.example", "invalid", "not-a-date"),
    ];
    const digest = buildMorningDigest({ ...window, ranked: rows });
    expect(digest.spec.children.map(card => card.props.url).sort())
      .toEqual(["https://inside.example", "https://start.example"]);
    expect(digest.spec.props.threadCount).toBe(2);
  });

  it("applies maxItems after filtering, not to the all-time input", () => {
    const rows = Array.from({ length: 15 }, (_, index) =>
      ranked(`https://example.com/${index}`, `Thread ${index}`, `2026-11-08T0${index % 9}:00:00.000Z`));
    rows.push(ranked("https://old-high.example", "Old", "2020-01-01T00:00:00.000Z"));
    const digest = buildMorningDigest({ ...window, ranked: rows, maxItems: 5 });
    expect(digest.spec.children).toHaveLength(5);
    expect(digest.spec.children.some(card => card.props.url === "https://old-high.example")).toBe(false);
    const overalls = digest.spec.children.map(card => card.props.overall);
    expect([...overalls].sort((a, b) => b - a)).toEqual(overalls);
  });

  it("rejects invalid or reversed windows instead of mislabeling rows", () => {
    expect(() => buildMorningDigest({ ...window, windowStart: "bad", ranked: [] })).toThrow(/windowStart/);
    expect(() => buildMorningDigest({ windowStart: window.windowEnd, windowEnd: window.windowStart, ranked: [] }))
      .toThrow(/after windowStart/);
  });

  it("attaches only KB-grounded drafts; ungrounded drafts are dropped", () => {
    const digest = buildMorningDigest({
      ...window,
      ranked: [
        ranked("https://a.example", "A", "2026-11-08T08:00:00.000Z"),
        ranked("https://b.example", "B", "2026-11-08T08:00:00.000Z"),
      ],
      drafts: [
        { url: "https://a.example", reply: "Grounded expert answer.", citations: ["kb:docs/positioning"] },
        { url: "https://b.example", reply: "Invented claim with no grounding.", citations: [] },
      ],
    });
    const a = digest.spec.children.find(card => card.props.url === "https://a.example")!;
    const b = digest.spec.children.find(card => card.props.url === "https://b.example")!;
    expect(a.props.draft?.citations).toEqual(["kb:docs/positioning"]);
    expect(b.props.draft).toBeUndefined();
    expect(digest.droppedDrafts).toEqual(["https://b.example"]);
  });

  it("enforces no links by default and permits one only when explicitly requested", () => {
    const postedAt = "2026-11-08T08:00:00.000Z";
    const urls = ["raw", "markdown", "plain", "requested"].map(name => `https://${name}.example`);
    const digest = buildMorningDigest({
      ...window,
      ranked: urls.map((url, index) => ranked(url, `Thread ${index}`, postedAt)),
      drafts: [
        { url: urls[0]!, reply: "See https://example.com/ours for details.", citations: ["kb:1"] },
        { url: urls[1]!, reply: "See [our guide](https://example.com/guide).", citations: ["kb:2"] },
        { url: urls[2]!, reply: "A complete expert answer with no product link.", citations: ["kb:3"] },
        { url: urls[3]!, reply: "The explicitly requested link: https://example.com/guide", citations: ["kb:4"], linkRequested: true },
      ],
    });
    const byUrl = new Map(digest.spec.children.map(card => [card.props.url, card]));
    expect(byUrl.get(urls[0]!)!.props.draft).toBeUndefined();
    expect(byUrl.get(urls[1]!)!.props.draft).toBeUndefined();
    expect(byUrl.get(urls[2]!)!.props.draft?.reply).toContain("no product link");
    expect(byUrl.get(urls[3]!)!.props.draft?.reply).toContain("https://example.com/guide");
    expect(digest.droppedDrafts.sort()).toEqual([urls[0]!, urls[1]!].sort());
    expect(draftContainsLink("Asked for www.example.com")).toBe(true);
    expect(draftContainsLink("Reference [guide][docs] and HTML <a href=\"/guide\">guide</a>.")).toBe(true);
    expect(draftContainsLink("No link, only a citation in structured props.")).toBe(false);
  });

  it("handles a genuinely empty window without crashing", () => {
    const digest = buildMorningDigest({
      ...window,
      ranked: [ranked("https://old.example", "Old", "2020-01-01T00:00:00.000Z")],
    });
    expect(digest.spec.children).toHaveLength(0);
    expect(digest.spec.props.threadCount).toBe(0);
    expect(digest.text).toContain("No ranked conversations");
  });
});
