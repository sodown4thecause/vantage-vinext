import { describe, expect, it } from "vitest";
import type { CollectedConversation } from "@/lib/collectors/types";
import {
  compareRanked,
  scoreConversation,
  SCORER_VERSION,
  SIGNAL_WEIGHTS,
  type ProductProfile,
} from "@/lib/scoring/five-signals";

const NOW = Date.parse("2026-11-08T09:00:00.000Z");

const profile: ProductProfile = {
  name: "Vantage",
  keywords: ["dev tools", "go-to-market", "seo", "ai visibility"],
  competitorNames: ["Ahrefs"],
};

function conversation(overrides: Partial<CollectedConversation> = {}): CollectedConversation {
  return {
    url: "https://news.ycombinator.com/item?id=1",
    title: "Looking for a go-to-market tool for dev tools",
    text: "How do I find developers asking for tools like mine? Looking for recommendations. " +
      "I tried 3 providers over 2 weeks and compared the results side by side.",
    postedAt: "2026-11-08T08:00:00.000Z",
    metrics: { likes: 5, replies: 4, reposts: 1 },
    provenance: { provider: "firecrawl_search", sourceType: "web_search", mocked: false },
    ...overrides,
  };
}

describe("scoreConversation", () => {
  it("is deterministic and stamped with the scorer version", () => {
    const a = scoreConversation(conversation(), profile, { now: NOW });
    const b = scoreConversation(conversation(), profile, { now: NOW });
    expect(a).toEqual(b);
    expect(a.scorerVersion).toBe(SCORER_VERSION);
  });

  it("weights sum to 1 and overall is the weighted combination", () => {
    expect(Object.values(SIGNAL_WEIGHTS).reduce((s, w) => s + w, 0)).toBeCloseTo(1);
    const result = scoreConversation(conversation(), profile, { now: NOW });
    const expected = Object.entries(SIGNAL_WEIGHTS)
      .reduce((sum, [name, weight]) => sum + result.signals[name as keyof typeof SIGNAL_WEIGHTS].score * weight, 0);
    expect(result.overall).toBeCloseTo(expected, 2);
  });

  it("scores fit from profile keywords and competitor mentions", () => {
    const strong = scoreConversation(conversation({
      title: "Vantage vs Ahrefs for dev tools go-to-market and ai visibility",
    }), profile, { now: NOW });
    expect(strong.signals.fit.score).toBeGreaterThan(0.8);
    expect(strong.signals.fit.rationale).toContain("Ahrefs");

    const offTopic = scoreConversation(conversation({
      title: "Best sourdough recipe",
      text: "Flour water salt yeast.",
    }), profile, { now: NOW });
    expect(offTopic.signals.fit.score).toBe(0);
  });

  it("neutral fit when no profile keywords are configured", () => {
    const result = scoreConversation(conversation(), { keywords: [] }, { now: NOW });
    expect(result.signals.fit.score).toBe(0.5);
  });

  it("detects buying/question intent and stays at zero for announcements", () => {
    const question = scoreConversation(conversation(), profile, { now: NOW });
    expect(question.signals.intent.score).toBeGreaterThan(0.3);

    const announcement = scoreConversation(conversation({
      title: "We shipped dark mode",
      text: "Our changelog entry for November is live now.",
    }), profile, { now: NOW });
    expect(announcement.signals.intent.score).toBe(0);
  });

  it("rewards concrete evidence: numbers, code, links, body length", () => {
    const rich = scoreConversation(conversation({
      text: "I compared 3 tools over 14 days. `pnpm add vantage` then https://example.com/results — " +
        "the referral traffic difference was significant enough that I wrote up the whole setup " +
        "with exact configs and query volumes for each provider we tried.",
    }), profile, { now: NOW });
    expect(rich.signals.evidence.score).toBeGreaterThan(0.8);

    const thin = scoreConversation(conversation({ text: "hello" }), profile, { now: NOW });
    expect(thin.signals.evidence.score).toBe(0);
  });

  it("log-scales momentum and stays neutral-low without metrics", () => {
    const hot = scoreConversation(conversation({ metrics: { replies: 50, likes: 100 } }), profile, { now: NOW });
    const quiet = scoreConversation(conversation({ metrics: { replies: 1, likes: 1 } }), profile, { now: NOW });
    expect(hot.signals.momentum.score).toBeGreaterThan(quiet.signals.momentum.score);

    const none = scoreConversation(conversation({ metrics: undefined }), profile, { now: NOW });
    expect(none.signals.momentum.score).toBe(0.3);
  });

  it("decays timing with a 24h half-life and handles missing/bad timestamps", () => {
    const fresh = scoreConversation(conversation({ postedAt: "2026-11-08T08:00:00.000Z" }), profile, { now: NOW });
    const dayOld = scoreConversation(conversation({ postedAt: "2026-11-07T08:00:00.000Z" }), profile, { now: NOW });
    const weekOld = scoreConversation(conversation({ postedAt: "2026-11-01T08:00:00.000Z" }), profile, { now: NOW });
    expect(dayOld.signals.timing.score).toBeCloseTo(fresh.signals.timing.score / 2, 1);
    expect(weekOld.signals.timing.score).toBeLessThan(dayOld.signals.timing.score);

    expect(scoreConversation(conversation({ postedAt: undefined }), profile, { now: NOW }).signals.timing.score).toBe(0.4);
    expect(scoreConversation(conversation({ postedAt: "not-a-date" }), profile, { now: NOW }).signals.timing.score).toBe(0.4);
  });

  it("marks winnable threads draftable: intent + fit + evidence required", () => {
    const winnable = scoreConversation(conversation(), profile, { now: NOW });
    expect(winnable.draftable).toBe(true);

    const noIntent = scoreConversation(conversation({
      title: "dev tools go-to-market seo",
      text: "dev tools go-to-market seo ai visibility with 42 numbers and https://example.com plus `code` and a long body ".repeat(4),
    }), profile, { now: NOW });
    expect(noIntent.draftable).toBe(false);
  });

  it("all signal scores stay within [0, 1]", () => {
    const extreme = scoreConversation(conversation({
      metrics: { replies: 100000, likes: 1000000, reposts: 50000 },
      title: profile.keywords.join(" ") + " " + profile.keywords.join(" "),
    }), profile, { now: NOW });
    for (const signal of Object.values(extreme.signals)) {
      expect(signal.score).toBeGreaterThanOrEqual(0);
      expect(signal.score).toBeLessThanOrEqual(1);
    }
    expect(extreme.overall).toBeLessThanOrEqual(1);
  });
});

describe("compareRanked", () => {
  it("orders by overall, then draftability, then freshness, then url", () => {
    const a = { conversation: conversation({ url: "https://a.example" }), score: scoreConversation(conversation(), profile, { now: NOW }) };
    const b = { conversation: conversation({ url: "https://b.example" }), score: { ...a.score, overall: a.score.overall + 0.01 } };
    expect(compareRanked(a, b)).toBeGreaterThan(0);
    expect(compareRanked(b, a)).toBeLessThan(0);

    const notDraftable = { ...a, score: { ...a.score, draftable: false } };
    expect(compareRanked(a, notDraftable)).toBeLessThan(0);

    const stale = {
      conversation: conversation({ url: "https://a.example", postedAt: "2026-11-01T08:00:00.000Z" }),
      score: a.score,
    };
    expect(compareRanked(a, stale)).toBeLessThan(0);
  });
});
