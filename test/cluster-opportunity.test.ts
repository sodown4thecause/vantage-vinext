import { describe, expect, it, vi } from "vitest";

import type { DecideFn, DecisionAnswer } from "@/lib/ai/decision";
import type { FiveSignalScore } from "@/lib/scoring/five-signals";
import type { ProblemGroup, ProblemThread } from "@/lib/queue/problem-groups";
import {
  DEFAULT_CLUSTER_OPPORTUNITY_THRESHOLD,
  assessClusterOpportunity,
  buildClusterOpportunityState,
} from "@/lib/queue/cluster-opportunity";

const score: FiveSignalScore = {
  signals: {
    fit: { score: 0.5, rationale: "r" },
    intent: { score: 0.5, rationale: "r" },
    evidence: { score: 0.5, rationale: "r" },
    momentum: { score: 0.5, rationale: "r" },
    timing: { score: 0.5, rationale: "r" },
  },
  overall: 0.5,
  draftable: true,
  scorerVersion: "test",
};

function thread(overrides: Partial<ProblemThread> = {}): ProblemThread {
  const url = overrides.url ?? "https://reddit.com/r/stripe/comments/a1/webhook";
  return {
    url,
    originalUrl: url,
    title: "Stripe webhook signature fails after secret rotation",
    resolution: "open",
    platform: "reddit",
    platformRule: {
      platform: "reddit",
      researchOnly: false,
      leadEligible: true,
      note: "lead eligible",
    },
    eligible: true,
    ineligibleReasons: [],
    stale: false,
    usefulness: 0.81,
    score,
    provider: "firecrawl_search",
    mocked: true,
    sourceCluster: "sc1",
    ...overrides,
  };
}

function hnThread(overrides: Partial<ProblemThread> = {}): ProblemThread {
  return thread({
    url: "https://news.ycombinator.com/item?id=4242",
    originalUrl: "https://news.ycombinator.com/item?id=4242",
    title: "Ask HN: Stripe webhook signature validation returns 400 after secret rotation",
    platform: "hn",
    platformRule: {
      platform: "hn",
      researchOnly: true,
      leadEligible: false,
      note: "research only",
    },
    eligible: false,
    ineligibleReasons: ["research_only"],
    ...overrides,
  });
}

function group(overrides: Partial<ProblemGroup> = {}): ProblemGroup {
  return {
    id: "group-1",
    title: "Stripe webhook signature failures",
    reason: "Shared topics: stripe, webhook",
    outcome: "lead",
    independentSourceCount: 2,
    openIssues: 2,
    lead: thread(),
    alternatives: [
      thread({
        url: "https://forum.example.com/t/stripe-webhook-400",
        originalUrl: "https://forum.example.com/t/stripe-webhook-400",
        title: "Webhook returns 400 after rotating endpoint secret",
        platform: "forum",
        platformRule: {
          platform: "forum",
          researchOnly: false,
          leadEligible: true,
          note: "lead eligible",
        },
        sourceCluster: "sc2",
      }),
    ],
    researchLinks: [],
    claimEvidence: "unverified_user_reports",
    sharedTopics: ["stripe", "webhook"],
    constraints: { versions: ["node@18"], errors: ["http@400"], environments: [] },
    bestUsefulness: 0.91,
    duplicateCopiesCollapsed: 0,
    ...overrides,
  };
}

const bool = (probability: number): DecisionAnswer => ({
  type: "boolean",
  probability,
});

function answers(
  overrides: Partial<Record<string, DecisionAnswer>> = {},
): { answers: Record<string, DecisionAnswer> } {
  return {
    answers: {
      alreadyAnswered: bool(0.1),
      liveOpening: bool(0.8),
      founderCanAdd: bool(0.8),
      concreteEvidence: bool(0.8),
      ...overrides,
    },
  };
}

describe("cluster opportunity", () => {
  it("makes one typed decide call on bounded state without popularity or quality metrics", async () => {
    const decide = vi.fn<DecideFn>(async () => answers());
    const noisy = group();
    (noisy as ProblemGroup & { metrics?: Record<string, number> }).metrics = {
      likes: 9999,
      views: 120000,
      upvotes: 500,
    };
    noisy.lead = thread({
      title: "Stripe webhook 400",
      usefulness: 0.93,
    });

    const result = await assessClusterOpportunity(noisy, { decide });

    expect(decide).toHaveBeenCalledTimes(1);
    const call = decide.mock.calls[0][0];
    expect(Object.keys(call.questions).sort()).toEqual([
      "alreadyAnswered",
      "concreteEvidence",
      "founderCanAdd",
      "liveOpening",
    ]);
    for (const question of Object.values(call.questions)) {
      expect(question.type).toBe("boolean");
    }
    const serialized = JSON.stringify(call.state);
    expect(JSON.stringify(buildClusterOpportunityState(noisy))).toBe(serialized);
    expect(serialized).not.toContain("metrics");
    expect(serialized).not.toContain("likes");
    expect(serialized).not.toContain("9999");
    expect(serialized).not.toContain("120000");
    expect(serialized).not.toContain("bestUsefulness");
    expect(serialized).not.toContain("usefulness");
    expect(serialized).not.toContain("score");
    expect(serialized).toContain("Stripe webhook 400");
    expect(result.decision).toBe("pursue");
    expect(result.reason).toBeNull();
    expect(result.threshold).toBe(DEFAULT_CLUSTER_OPPORTUNITY_THRESHOLD);
    expect(result.probabilities.liveOpening).toBe(0.8);
    expect(result.explanation).toContain("pursue");
  });

  it("flips the decision when the threshold changes", async () => {
    const decide = vi.fn<DecideFn>(async () =>
      answers({
        alreadyAnswered: bool(0.1),
        liveOpening: bool(0.55),
        founderCanAdd: bool(0.6),
        concreteEvidence: bool(0.8),
      }),
    );
    const permissive = await assessClusterOpportunity(group(), { decide, threshold: 0.5 });
    const strict = await assessClusterOpportunity(group(), { decide, threshold: 0.65 });
    expect(permissive.decision).toBe("pursue");
    expect(strict.decision).toBe("skip");
    expect(strict.reason).toBe("no-concrete-opening");
  });

  it("maps each boolean rule to its skip reason", async () => {
    const cases: Array<{
      overrides: Partial<Record<string, DecisionAnswer>>;
      reason: string;
    }> = [
      {
        overrides: { alreadyAnswered: bool(0.7) },
        reason: "already-answered",
      },
      {
        overrides: { liveOpening: bool(0.4) },
        reason: "no-concrete-opening",
      },
      {
        overrides: { founderCanAdd: bool(0.4) },
        reason: "nothing-new-from-this-founder",
      },
      {
        overrides: { concreteEvidence: bool(0.4) },
        reason: "insufficient-evidence",
      },
    ];
    for (const entry of cases) {
      const decide = vi.fn<DecideFn>(async () => answers(entry.overrides));
      const result = await assessClusterOpportunity(group(), { decide, threshold: 0.5 });
      expect(result.decision).toBe("skip");
      expect(result.reason).toBe(entry.reason);
    }
  });

  it("skips groups with no independent sources without calling the model", async () => {
    const decide = vi.fn<DecideFn>();
    const result = await assessClusterOpportunity(
      group({ independentSourceCount: 0, lead: null, alternatives: [], researchLinks: [] }),
      { decide },
    );
    expect(decide).not.toHaveBeenCalled();
    expect(result.decision).toBe("skip");
    expect(result.reason).toBe("no-concrete-opening");
  });

  it("returns research when there is no lead but evidence links exist, and skip when empty", async () => {
    const decide = vi.fn<DecideFn>(async () => answers());
    const noLead = await assessClusterOpportunity(
      group({ outcome: "research", lead: null, researchLinks: [hnThread()], alternatives: [] }),
      { decide },
    );
    expect(noLead.decision).toBe("research");
    expect(noLead.reason).toBeNull();

    const empty = await assessClusterOpportunity(
      group({
        outcome: "empty",
        lead: null,
        alternatives: [],
        researchLinks: [],
        independentSourceCount: 1,
      }),
      { decide },
    );
    expect(empty.decision).toBe("skip");
    expect(empty.reason).toBe("no-concrete-opening");
  });

  it("keeps HN research-only clusters from ever being pursued", async () => {
    const decide = vi.fn<DecideFn>(async () => answers());
    const hnResearch = await assessClusterOpportunity(
      group({ outcome: "research", lead: null, researchLinks: [hnThread()], alternatives: [] }),
      { decide },
    );
    expect(hnResearch.decision).toBe("research");

    // Even if a malformed group carries an HN lead, it is never a pursue target.
    const hnLead = await assessClusterOpportunity(
      group({ outcome: "lead", lead: hnThread({ eligible: true }), alternatives: [] }),
      { decide },
    );
    expect(hnLead.decision).toBe("research");
    expect(hnLead.decision).not.toBe("pursue");

    const hnOnlyEmpty = await assessClusterOpportunity(
      group({ outcome: "empty", lead: null, researchLinks: [], alternatives: [], independentSourceCount: 1 }),
      { decide },
    );
    expect(hnOnlyEmpty.decision).toBe("skip");
  });

  it("fails safely on refusal, malformed answers, provider errors and invalid thresholds", async () => {
    const providerFailure = new Error("provider body secret");
    const cases: DecideFn[] = [
      async () => ({ answers: { ...answers().answers, liveOpening: { type: "refusal" } } }),
      async () => ({ answers: { ...answers().answers, founderCanAdd: undefined as unknown as DecisionAnswer } }),
      async () => ({
        answers: { ...answers().answers, concreteEvidence: { type: "boolean", probability: -1 } },
      }),
      async () => {
        throw providerFailure;
      },
    ];
    for (const decide of cases) {
      await expect(assessClusterOpportunity(group(), { decide })).rejects.toThrow(
        "Cluster opportunity check failed; no decision was produced.",
      );
    }

    try {
      await assessClusterOpportunity(group(), { decide: cases[3]! });
      throw new Error("expected rejection");
    } catch (error) {
      expect((error as Error).message).toBe(
        "Cluster opportunity check failed; no decision was produced.",
      );
      expect((error as Error).cause).toBe(providerFailure);
      expect(String(error)).not.toContain("provider body secret");
    }

    await expect(assessClusterOpportunity(group(), { threshold: 2 })).rejects.toThrow(
      RangeError,
    );
  });
});
