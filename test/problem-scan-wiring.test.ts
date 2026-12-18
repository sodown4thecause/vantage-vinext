import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SCAN_PROBLEM_FINDING_CHARS,
  SCAN_PROBLEM_MAX_GROUPS,
  runScan,
  type ScanDeps,
} from "@/lib/agents/scan";
import { InMemoryConversationStore, InMemoryRunStore } from "@/lib/agents/store";
import type { ScanRequest } from "@/lib/agents/types";
import type { DecideFn, DecisionAnswer } from "@/lib/ai/decision";
import { getCollector } from "@/lib/collectors/registry";
import type { CollectedConversation } from "@/lib/collectors/types";
import type { SynthesizeClusterFn } from "@/lib/queue/cluster-synthesis";

vi.mock("@/lib/collectors/registry", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/collectors/registry")>(
      "@/lib/collectors/registry",
    );
  return { ...actual, getCollector: vi.fn(actual.getCollector) };
});

const NOW = new Date("2026-12-17T12:00:00.000Z");

function conversation(url: string, title: string, text: string): CollectedConversation {
  return {
    url,
    title,
    text,
    postedAt: "2026-12-17T10:00:00.000Z",
    provenance: { provider: "fixture", sourceType: "web_search", mocked: true },
  };
}

const stripeReddit = conversation(
  "https://reddit.com/r/stripe/comments/a1/webhook",
  "Stripe webhook signature validation returns 400 after rotating secret",
  "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 in Linux production. Looking for recommendations.",
);
const stripeForum = conversation(
  "https://forum.example.com/t/stripe-webhook-400",
  "Stripe webhook signature validation fails with 400 when endpoint secret changes",
  "Stripe webhook signature validation fails with HTTP 400 after the endpoint secret changes on Node 18 in Linux production. Looking for recommendations.",
);

function request(overrides: Partial<ScanRequest> = {}): ScanRequest {
  return {
    workspaceId: "ws-1",
    operationId: "op-1",
    sources: [
      {
        collector: "firecrawl-forum-sweep",
        sourceId: "forums",
        config: { queries: ["stripe webhook"] },
      },
    ],
    ...overrides,
  };
}

function deps(overrides: Partial<ScanDeps> = {}): ScanDeps {
  return {
    conversations: new InMemoryConversationStore(),
    runs: new InMemoryRunStore(),
    profile: { keywords: ["stripe", "webhook"] },
    now: () => NOW,
    ...overrides,
  };
}

function mockCollector(conversations: CollectedConversation[]) {
  const run = vi.fn(async () => ({
    conversations,
    nextState: { cursor: null },
  }));
  vi.mocked(getCollector).mockReturnValue({ name: "fake", run });
  return run;
}

beforeEach(() => {
  vi.mocked(getCollector).mockClear();
});

describe("scan problem clustering wiring", () => {
  it("attaches deterministic problem plan, groups and findings to scan results", async () => {
    mockCollector([stripeReddit, stripeForum]);
    const result = await runScan(request(), deps());

    expect(result.problemPlan).toBeDefined();
    expect(result.problemPlan?.groups).toHaveLength(1);
    expect(result.problemPlan?.groups[0]?.independentSourceCount).toBe(2);
    expect(result.problemGroups).toHaveLength(1);
    expect(result.problemGroups?.[0]?.finding).toContain("Recurring problem:");
    expect(result.problemFindings).toContain("Recurring problem:");
    expect(result.failures).toEqual([]);
  });

  it("replays the same computed problem fields from stored ranked conversations", async () => {
    const shared = deps();
    mockCollector([stripeReddit, stripeForum]);

    const first = await runScan(request(), shared);
    const replay = await runScan(request(), shared);

    expect(replay.replayed).toBe(true);
    expect(replay.problemFindings).toBe(first.problemFindings);
    expect(replay.problemPlan?.groups.map((group) => group.id)).toEqual(
      first.problemPlan?.groups.map((group) => group.id),
    );
    expect(replay.problemGroups).toEqual(first.problemGroups);
  });

  it("wires runtime problem analysis into scans by default", async () => {
    mockCollector([stripeReddit, stripeForum]);
    const result = await runScan(request(), deps());

    expect(result.problemPlan?.semanticStatus).toBeDefined();
    expect(result.problemPlan?.semanticStatus?.threshold).toBeGreaterThan(0);
  });

  it("uses injected problemAnalysis deps without live calls", async () => {
    const synthesize: SynthesizeClusterFn = vi.fn(async () => ({
      title: "Stripe webhook signature validation",
      summary: "Recurring Stripe webhook signature validation failure.",
      problemStatement: "Validation fails after secret rotation.",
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
    mockCollector([stripeReddit, stripeForum]);

    const result = await runScan(
      request(),
      deps({ problemAnalysis: { synthesize, decide } }),
    );

    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledTimes(2);
    expect(result.problemGroups?.[0]?.synthesis?.summary).toBe(
      "Recurring Stripe webhook signature validation failure.",
    );
    expect(result.problemFindings).toContain(
      "Recurring Stripe webhook signature validation failure.",
    );
  });

  it("caps problem groups and returned finding text on large scans", async () => {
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
      );
    });
    mockCollector(manyGroups);

    const result = await runScan(request(), deps());

    expect(result.problemPlan?.groups.length).toBeLessThanOrEqual(
      SCAN_PROBLEM_MAX_GROUPS,
    );
    expect(result.problemGroups?.length).toBeLessThanOrEqual(
      SCAN_PROBLEM_MAX_GROUPS,
    );
    for (const group of result.problemGroups ?? []) {
      expect(group.finding.length).toBeLessThanOrEqual(
        SCAN_PROBLEM_FINDING_CHARS,
      );
    }
    expect(result.problemFindings?.length).toBeLessThanOrEqual(4_000);
  });

  it("keeps empty scans honest without inventing problem groups", async () => {
    mockCollector([]);
    const result = await runScan(request(), deps());

    expect(result.problemPlan?.groups).toEqual([]);
    expect(result.problemGroups).toEqual([]);
    expect(result.problemFindings).toBe("No recurring problems found.");
  });
});
