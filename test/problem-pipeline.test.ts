import { afterEach, describe, expect, it, vi } from "vitest";

import type { DecideFn, DecisionAnswer, DecideInput } from "@/lib/ai/decision";
import type { CollectedConversation } from "@/lib/collectors/types";
import {
  CLUSTER_COHERENCE_ERROR,
  CLUSTER_SYNTHESIS_ERROR,
  type ClusterSynthesisProjection,
  type SynthesizeClusterFn,
} from "@/lib/queue/cluster-synthesis";
import { analyzeProblemThreads } from "@/lib/queue/problem-pipeline";
import type { ProblemThreadInput } from "@/lib/queue/problem-groups";
import type { FiveSignalScore, ProductProfile } from "@/lib/scoring/five-signals";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const WORKSPACE = "workspace-a";

const PROFILE: ProductProfile = {
  name: "ContextForDev",
  keywords: ["stripe", "webhook", "docker", "postgres"],
};

const OPTIONS = {
  workspaceId: WORKSPACE,
  profile: PROFILE,
  now: NOW,
  maxAgeHours: 72,
};

function at(hoursAgo: number): string {
  return new Date(NOW - hoursAgo * 3_600_000).toISOString();
}

function conv(input: {
  url: string;
  title: string;
  text: string;
  postedAt?: string;
}): CollectedConversation {
  return {
    url: input.url,
    title: input.title,
    text: input.text,
    ...(input.postedAt ? { postedAt: input.postedAt } : {}),
    metrics: { likes: 99, replies: 42 },
    provenance: {
      provider: "firecrawl_search",
      sourceType: "web_search",
      mocked: false,
    },
  };
}

const SCORE: FiveSignalScore = {
  signals: {
    fit: { score: 0.8, rationale: "r" },
    intent: { score: 0.8, rationale: "r" },
    evidence: { score: 0.8, rationale: "r" },
    momentum: { score: 0.4, rationale: "r" },
    timing: { score: 0.8, rationale: "r" },
  },
  overall: 0.72,
  draftable: true,
  scorerVersion: "test",
};

function row(
  conversation: CollectedConversation,
  extra: Partial<ProblemThreadInput> = {},
): ProblemThreadInput {
  return {
    workspaceId: WORKSPACE,
    conversation,
    resolution: "open",
    score: SCORE,
    ...extra,
  };
}

const stripeComplaint = row(
  conv({
    url: "https://reddit.com/r/stripe/comments/a1/webhook",
    title: "Stripe webhook signature validation returns 400 after rotating secret",
    text: "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18 in Linux production. Looking for recommendations.",
    postedAt: at(3),
  }),
);

const stripeForum = row(
  conv({
    url: "https://forum.example.com/t/stripe-webhook-400",
    title: "Stripe webhook signature validation fails with 400 when endpoint secret changes",
    text: "Stripe webhook signature validation fails with HTTP 400 after the endpoint secret changes on Node 18 in Linux production. Looking for recommendations.",
    postedAt: at(2),
  }),
);

const dockerComplaint = row(
  conv({
    url: "https://reddit.com/r/devops/comments/b2/docker-cache",
    title: "Docker compose build cache misses every deploy",
    text: "Docker compose build cache misses every deploy and installs dependencies again on Linux. Looking for recommendations.",
    postedAt: at(3),
  }),
);

const dockerForum = row(
  conv({
    url: "https://forum.example.com/t/docker-cache-miss",
    title: "Docker compose build cache misses on every deployment",
    text: "Docker compose build cache misses on every deployment and installs dependencies again on Linux. Looking for recommendations.",
    postedAt: at(2),
  }),
);

function synthesizeResult(): SynthesizeClusterFn {
  return vi.fn(async (_projection: ClusterSynthesisProjection) => ({
    title: "Stripe webhook signature validation",
    summary:
      "Founders struggle to validate Stripe webhook signatures after secret rotation.",
    problemStatement: "Role and permissions block developer workflow after an upgrade.",
  }));
}

function decideFake(): DecideFn {
  return vi.fn(async (input: DecideInput) => {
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
}

const fakeEmbed = vi.fn(async (texts: string[]) =>
  texts.map(() => [1, 0, 0]),
);

afterEach(() => {
  vi.restoreAllMocks();
  fakeEmbed.mockClear();
});

describe("analyzeProblemThreads", () => {
  it("runs the deterministic grouping and formatting path without model calls", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("network disabled"));

    const result = await analyzeProblemThreads(
      [stripeComplaint, stripeForum],
      OPTIONS,
    );

    expect(result.plan.groups).toHaveLength(1);
    expect(result.plan.groups[0]!.independentSourceCount).toBe(2);
    expect(result.plan.semanticStatus).toBeUndefined();
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]!.finding).toContain("Recurring problem:");
    expect(result.findings).toContain("Recurring problem:");
    expect(result.groups[0]!.synthesis).toBeUndefined();
    expect(result.groups[0]!.coherence).toBeUndefined();
    expect(result.groups[0]!.opportunity).toBeUndefined();
    expect(result.filtered).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("applies optional post-filter rules and keeps rejected reasons", async () => {
    const spam = row(
      conv({
        url: "https://forum.example.com/t/crypto-webhook",
        title: "Stripe webhook crypto airdrop",
        text: "Stripe webhook signature validation crypto airdrop spam",
        postedAt: at(1),
      }),
    );

    const result = await analyzeProblemThreads(
      [stripeComplaint, stripeForum, spam],
      { ...OPTIONS, filter: { excludedKeywords: ["airdrop"] } },
    );

    expect(result.filtered?.rejected).toHaveLength(1);
    expect(result.filtered?.rejected[0]!.reason).toBe("excluded_keyword");
    expect(result.filtered?.foreignWorkspace).toBe(0);
    expect(result.plan.stats.read).toBe(2);
  });

  it("semantically merges deterministic groups when an embedder is injected", async () => {
    const result = await analyzeProblemThreads(
      [stripeComplaint, stripeForum, dockerComplaint, dockerForum],
      OPTIONS,
      { embed: fakeEmbed },
    );

    expect(fakeEmbed).toHaveBeenCalledTimes(1);
    expect(result.plan.semanticStatus?.applied).toBe(true);
    expect(result.plan.semanticStatus?.degraded).toBe(false);
    expect(result.plan.semanticStatus?.groupsBefore).toBe(2);
    expect(result.plan.semanticStatus?.groupsAfter).toBe(1);
    expect(result.plan.semanticStatus?.mergedClusterCount).toBe(1);
    expect(result.plan.groups).toHaveLength(1);
  });

  it("keeps deterministic groups and reports degraded semantic status on embed failure", async () => {
    const deterministic = await analyzeProblemThreads(
      [stripeComplaint, stripeForum, dockerComplaint, dockerForum],
      OPTIONS,
    );
    const failingEmbed = vi.fn(async () => {
      throw new Error("embed provider down");
    });

    const result = await analyzeProblemThreads(
      [stripeComplaint, stripeForum, dockerComplaint, dockerForum],
      OPTIONS,
      { embed: failingEmbed },
    );

    expect(result.plan.semanticStatus?.applied).toBe(false);
    expect(result.plan.semanticStatus?.degraded).toBe(true);
    expect(result.plan.semanticStatus?.degradedReason).toBe(
      "embedding_call_failed",
    );
    expect(result.plan.groups.map((group) => group.id)).toEqual(
      deterministic.plan.groups.map((group) => group.id),
    );
  });

  it("runs one synthesis and coherence/opportunity assessment per group through injected deps", async () => {
    const synthesize = synthesizeResult();
    const decide = decideFake();

    const result = await analyzeProblemThreads(
      [stripeComplaint, stripeForum],
      OPTIONS,
      { synthesize, decide },
    );

    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledTimes(2);
    expect(result.groups).toHaveLength(1);
    const group = result.groups[0]!;
    expect(group.synthesis?.summary).toContain("Stripe webhook signatures");
    expect(group.coherence?.coherent).toBe(true);
    expect(group.coherence?.probability).toBe(0.9);
    expect(group.opportunity?.decision).toBe("pursue");
    expect(group.finding).toContain(group.synthesis!.summary);
    expect(result.findings).toContain(group.synthesis!.summary);
  });

  it("passes only bounded, URL-free projection state to synthesis and hides provider errors", async () => {
    const sensitiveBody = "SENSITIVE_BODY_MARKER should never reach a model";
    const withSensitiveBody = row(
      conv({
        url: "https://reddit.com/r/stripe/comments/s1/secret",
        title: "Stripe webhook signature validation leaks state",
        text: `Stripe webhook signature validation fails with HTTP 400 on Node 18 in Linux production. ${sensitiveBody}`,
        postedAt: at(1),
      }),
    );
    const synthesize = vi.fn(async (projection: ClusterSynthesisProjection) => {
      const serialized = JSON.stringify(projection);
      expect(serialized).not.toContain("SENSITIVE_BODY_MARKER");
      expect(serialized).not.toContain("https://");
      expect(serialized).not.toContain("likes");
      return {
        title: "Stripe webhook signature validation",
        summary: "Summary.",
        problemStatement: "Statement.",
      };
    });

    await analyzeProblemThreads(
      [stripeComplaint, stripeForum, withSensitiveBody],
      OPTIONS,
      { synthesize },
    );
    expect(synthesize).toHaveBeenCalledTimes(1);

    const failing = vi.fn(async () => {
      throw new Error("raw provider error body with secret");
    });
    const result = await analyzeProblemThreads(
      [stripeComplaint, stripeForum],
      OPTIONS,
      { synthesize: failing },
    );
    expect(result.groups[0]!.synthesis).toBeUndefined();
    expect(result.groups[0]!.synthesisError).toBe(CLUSTER_SYNTHESIS_ERROR);
    expect(JSON.stringify(result.groups[0])).not.toContain("raw provider");
  });

  it("records safe coherence errors without aborting remaining groups", async () => {
    const failingDecide = vi.fn(async () => {
      throw new Error("coherence provider body");
    });

    const result = await analyzeProblemThreads(
      [stripeComplaint, stripeForum],
      OPTIONS,
      { decide: failingDecide },
    );

    expect(result.groups[0]!.coherence).toBeUndefined();
    expect(result.groups[0]!.coherenceError).toBe(CLUSTER_COHERENCE_ERROR);
    expect(result.groups[0]!.opportunity).toBeUndefined();
    expect(result.groups[0]!.opportunityError).toBeTruthy();
    expect(result.groups[0]!.finding).toContain("Recurring problem:");
  });

  it("handles empty input with the formatter's honest empty output", async () => {
    const result = await analyzeProblemThreads([], OPTIONS);

    expect(result.plan.groups).toEqual([]);
    expect(result.groups).toEqual([]);
    expect(result.findings).toBe("No recurring problems found.");
    expect(result.plan.stats.read).toBe(0);
  });
});
