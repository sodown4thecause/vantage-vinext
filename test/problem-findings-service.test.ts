import { afterEach, describe, expect, it, vi } from "vitest";

import type { CollectedConversation } from "@/lib/collectors/types";
import type { DecideFn, DecisionAnswer } from "@/lib/ai/decision";
import { DEFAULT_MAX_FINDING_GROUPS } from "@/lib/queue/problem-finding";
import { DEV_WORKSPACE_ID } from "@/lib/workspace/access";
import {
  MAX_PROBLEM_GROUP_FINDING_CHARS,
  getProblemFindingSummary,
  isConversationEvidenceSource,
  loadProblemConversations,
  mapEvidenceRowToConversation,
  mapEvidenceRowsToConversations,
  sourceTypeFromEvidence,
} from "@/lib/workspace/problem-findings";

const NOW = new Date("2026-12-17T12:00:00.000Z");
const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";

function conversation(
  url: string,
  title: string,
  text: string,
  hoursAgo = 2,
): CollectedConversation {
  return {
    url,
    title,
    text,
    postedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
    provenance: { provider: "fixture", sourceType: "web_search", mocked: true },
  };
}

const stripePair: CollectedConversation[] = [
  conversation(
    "https://reddit.com/r/stripe/comments/a1/webhook",
    "Stripe webhook signature validation returns 400 after rotating secret",
    "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 in Linux production. Looking for recommendations.",
    3,
  ),
  conversation(
    "https://forum.example.com/t/stripe-webhook-400",
    "Stripe webhook signature validation fails with 400 when endpoint secret changes",
    "Stripe webhook signature validation fails with HTTP 400 after the endpoint secret changes on Node 18 in Linux production. Looking for recommendations.",
    2,
  ),
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("loadProblemConversations", () => {
  it("serves a realistic memory fixture only for the dev workspace", async () => {
    vi.stubEnv("VANTAGE_BACKEND", "memory");

    const conversations = await loadProblemConversations(DEV_WORKSPACE_ID, {
      now: () => NOW,
    });

    expect(conversations.length).toBeGreaterThanOrEqual(3);
    for (const item of conversations) {
      expect(item.provenance.provider).toBe("fixture");
      expect(item.provenance.mocked).toBe(true);
      expect(item.metrics).toBeUndefined();
      expect(item.url).toMatch(/^https:\/\//);
    }
    expect(await loadProblemConversations(WS_B, { now: () => NOW })).toEqual(
      [],
    );
  });

  it("uses an injected loader for the requested workspace without touching a backend", async () => {
    const loader = vi.fn(async () => stripePair);

    const conversations = await loadProblemConversations(WS_B, {
      loadConversations: loader,
    });

    expect(loader).toHaveBeenCalledWith(WS_B);
    expect(conversations).toEqual(stripePair);
  });
});

describe("source mapping helpers", () => {
  it("infers source types from source names and URLs", () => {
    expect(sourceTypeFromEvidence("reddit", "https://example.com/x")).toBe(
      "reddit",
    );
    expect(
      sourceTypeFromEvidence("firecrawl", "https://www.reddit.com/r/dev"),
    ).toBe("reddit");
    expect(sourceTypeFromEvidence("x", "https://example.com/x")).toBe("x");
    expect(sourceTypeFromEvidence("twitter", "https://example.com/x")).toBe(
      "x",
    );
    expect(sourceTypeFromEvidence("crawler", "https://x.com/dev/status/1")).toBe(
      "x",
    );
    expect(sourceTypeFromEvidence("crawler", "https://forum.example.com/t/1")).toBe(
      "web_search",
    );
  });

  it("maps an evidence row to a conversation with safe provenance and no metrics", () => {
    const mapped = mapEvidenceRowToConversation({
      source: "reddit",
      url: "https://reddit.com/r/dev/comments/1/x",
      author: "builder",
      title: "Stripe webhook fails",
      body: "Detailed body",
      publishedAt: NOW,
    });

    expect(mapped).toEqual({
      url: "https://reddit.com/r/dev/comments/1/x",
      title: "Stripe webhook fails",
      text: "Detailed body",
      author: "builder",
      postedAt: NOW.toISOString(),
      provenance: {
        provider: "reddit",
        sourceType: "reddit",
        mocked: false,
      },
    });
    expect(mapped.metrics).toBeUndefined();
  });

  it("handles missing nullable evidence fields safely", () => {
    const mapped = mapEvidenceRowToConversation({
      source: "crawler",
      url: null,
      author: null,
      title: "Undated post",
      body: "Body",
      publishedAt: null,
    });

    expect(mapped.url).toBe("");
    expect(mapped.author).toBeUndefined();
    expect(mapped.postedAt).toBeUndefined();
    expect(mapped.provenance.sourceType).toBe("web_search");
  });

  it("excludes non-conversation evidence sources such as DataForSEO and docs", () => {
    for (const nonConversation of [
      "dataforseo:serp",
      "dataforseo:keyword_gap",
      "DATAFORSEO:domain_rank",
      "seo:audit",
      "geo:baseline",
      "docs",
      "documentation",
      "product-docs",
      "kb",
      "knowledge",
      "changelog",
      "pricing",
      "website",
      "note",
      "upload",
      "   ",
    ]) {
      expect(
        isConversationEvidenceSource(nonConversation),
        nonConversation,
      ).toBe(false);
    }

    for (const community of [
      "reddit",
      "reddit-tinyfish",
      "x",
      "twitter",
      "hacker-news",
      "devto",
      "stackoverflow",
      "github-discussions",
      "firecrawl",
      "firecrawl-forum-sweep",
      "crawl4ai",
      "web_search",
      "crawler",
      "fixture",
    ]) {
      expect(isConversationEvidenceSource(community), community).toBe(true);
    }
  });

  it("drops non-conversation evidence rows before problem clustering", () => {
    const conversations = mapEvidenceRowsToConversations([
      {
        source: "dataforseo:serp",
        url: "https://contextfor.dev",
        author: null,
        title: "DataForSEO serp observation",
        body: "Top 10 results for nextjs monitoring",
        publishedAt: NOW,
      },
      {
        source: "docs",
        url: "https://contextfor.dev/docs/install",
        author: null,
        title: "Install guide",
        body: "Run pnpm install",
        publishedAt: NOW,
      },
      {
        source: "reddit",
        url: "https://reddit.com/r/nextjs/comments/1/oom",
        author: "builder",
        title: "Next.js build OOM on Node 20",
        body: "Heap out of memory in Docker",
        publishedAt: NOW,
      },
    ]);

    expect(conversations).toHaveLength(1);
    expect(conversations[0]?.url).toBe("https://reddit.com/r/nextjs/comments/1/oom");
    expect(conversations[0]?.provenance.sourceType).toBe("reddit");
  });
});

describe("getProblemFindingSummary", () => {
  it("returns deterministic findings, groups and stats from memory mode", async () => {
    vi.stubEnv("VANTAGE_BACKEND", "memory");

    const first = await getProblemFindingSummary(
      DEV_WORKSPACE_ID,
      { maxGroups: 5 },
      { now: () => NOW },
    );
    const second = await getProblemFindingSummary(
      DEV_WORKSPACE_ID,
      { maxGroups: 5 },
      { now: () => NOW },
    );

    expect(first.groups.length).toBeGreaterThanOrEqual(1);
    expect(first.findings).toContain("Recurring problem:");
    expect(first.stats.read).toBeGreaterThanOrEqual(3);
    expect(second).toEqual(first);
  });

  it("caps groups and per-group finding text when maxGroups is omitted", async () => {
    const words = [
      "xylophone",
      "quokka",
      "zephyr",
      "vortex",
      "nimbus",
      "krypton",
      "obsidian",
      "cobalt",
      "marigold",
      "saffron",
      "tundra",
      "quartz",
      "falcon",
      "harbor",
      "lantern",
      "meadow",
      "nebula",
      "opal",
      "prairie",
      "ripple",
      "summit",
      "thistle",
      "umber",
      "velvet",
    ];
    const manyGroups = Array.from({ length: 8 }, (_, index) => {
      const a = words[index * 3]!;
      const b = words[index * 3 + 1]!;
      const c = words[index * 3 + 2]!;
      return conversation(
        `https://forum.example.com/t/${a}-${index}`,
        `${a} ${b}`,
        `${a} ${b} ${c} ${a} ${b} ${c}`,
        2,
      );
    });

    const summary = await getProblemFindingSummary(
      WS_A,
      { now: NOW.getTime() },
      { loadConversations: async () => manyGroups },
    );

    expect(summary.stats.read).toBe(8);
    expect(summary.groups.length).toBeLessThanOrEqual(
      DEFAULT_MAX_FINDING_GROUPS,
    );
    expect(summary.stats.groups).toBeLessThanOrEqual(
      DEFAULT_MAX_FINDING_GROUPS,
    );
    for (const group of summary.groups) {
      expect(group.finding.length).toBeLessThanOrEqual(
        MAX_PROBLEM_GROUP_FINDING_CHARS,
      );
    }
    expect(summary.findings.length).toBeLessThanOrEqual(4_000);
  });

  it("bounds long group finding text to the returned summary character limit", async () => {
    const longTitle = `Stripe webhook ${"x".repeat(5_000)}`;
    const summary = await getProblemFindingSummary(
      WS_A,
      { now: NOW.getTime(), profile: { keywords: ["stripe", "webhook"] } },
      {
        loadConversations: async () => [
          conversation(
            "https://forum.example.com/t/stripe-long-title",
            longTitle,
            "Stripe webhook signature validation fails on Node 18 in Linux production. Looking for recommendations.",
            2,
          ),
        ],
      },
    );

    expect(summary.groups).toHaveLength(1);
    expect(summary.groups[0]!.finding.length).toBeLessThanOrEqual(
      MAX_PROBLEM_GROUP_FINDING_CHARS,
    );
    expect(summary.groups[0]!.finding).toContain("[truncated]");
    expect(summary.findings.length).toBeLessThanOrEqual(4_000);
  });

  it("handles an empty workspace/loader honestly", async () => {
    const summary = await getProblemFindingSummary(
      WS_A,
      {},
      { loadConversations: async () => [] },
    );

    expect(summary.findings).toBe("No recurring problems found.");
    expect(summary.groups).toEqual([]);
    expect(summary.stats.read).toBe(0);
  });

  it("keeps workspace scoping through the injected loader", async () => {
    const loader = vi.fn(async (_workspaceId: string) => []);

    await getProblemFindingSummary(WS_B, {}, { loadConversations: loader });

    expect(loader).toHaveBeenCalledWith(WS_B);
  });

  it("uses injected synthesis and decide deps and one call per group", async () => {
    const synthesize = vi.fn(async () => ({
      title: "Stripe webhook signature validation",
      summary: "Recurring Stripe webhook signature validation failure.",
      problemStatement: "Validation fails after rotation.",
    }));
    const decide: DecideFn = vi.fn(async (input) => {
      const answers: Record<string, DecisionAnswer> = {};
      if ("coherent" in input.questions) {
        answers.coherent = { type: "boolean", probability: 0.9 };
      } else {
        answers.alreadyAnswered = { type: "boolean", probability: 0.1 };
        answers.liveOpening = { type: "boolean", probability: 0.9 };
        answers.founderCanAdd = { type: "boolean", probability: 0.8 };
        answers.concreteEvidence = { type: "boolean", probability: 0.8 };
      }
      return { answers };
    });

    const summary = await getProblemFindingSummary(
      WS_A,
      { now: NOW.getTime(), profile: { keywords: ["stripe", "webhook"] } },
      {
        loadConversations: async () => stripePair,
        synthesize,
        decide,
      },
    );

    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledTimes(2);
    expect(summary.groups).toHaveLength(1);
    expect(summary.groups[0]?.synthesis?.summary).toBe(
      "Recurring Stripe webhook signature validation failure.",
    );
    expect(summary.groups[0]?.finding).toContain(
      "Recurring Stripe webhook signature validation failure.",
    );
    expect(summary.findings).toContain(
      "Recurring Stripe webhook signature validation failure.",
    );
  });

  it("propagates loader failures for the chat tool to map to a safe error", async () => {
    await expect(
      getProblemFindingSummary(
        WS_A,
        {},
        {
          loadConversations: async () => {
            throw new Error("raw database failure");
          },
        },
      ),
    ).rejects.toThrow("raw database failure");
  });
});
