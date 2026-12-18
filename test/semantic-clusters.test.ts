import { describe, expect, it } from "vitest";

import type { CollectedConversation } from "@/lib/collectors/types";
import {
  groupProblemThreads,
  type ProblemGroupPlan,
  type ProblemThreadInput,
} from "@/lib/queue/problem-groups";
import {
  DEFAULT_SEMANTIC_THRESHOLD,
  MAX_EMBEDDING_TEXT_CHARS,
  MAX_SEMANTIC_GROUPS,
  clusterProblemGroupsSemantically,
  groupProblemThreadsSemantically,
  type SemanticEmbedFn,
} from "@/lib/queue/semantic-clusters";
import {
  scoreConversation,
  type FiveSignalScore,
  type ProductProfile,
} from "@/lib/scoring/five-signals";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const WORKSPACE = "workspace-a";

const PROFILE: ProductProfile = {
  name: "ContextForDev",
  keywords: ["stripe", "webhook", "billing", "docker", "invoice"],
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
    provenance: {
      provider: "firecrawl_search",
      sourceType: "web_search",
      mocked: false,
    },
  };
}

/** Draftable score with configurable usefulness inputs; avoids topic text affecting scoring. */
function scoreWith(level: number): FiveSignalScore {
  const base = scoreConversation(
    conv({
      url: "https://example.com/score",
      title: "Stripe webhook failure",
      text:
        "How do I fix this Stripe webhook failure? Looking for recommendations from people who hit the same issue. " +
        "I reproduced it twice with 2 failed attempts and captured the output at https://example.com/log/123.",
      postedAt: at(1),
    }),
    PROFILE,
    { now: NOW },
  );
  return {
    ...base,
    draftable: true,
    signals: {
      ...base.signals,
      fit: { ...base.signals.fit, score: level },
      intent: { ...base.signals.intent, score: level },
      evidence: { ...base.signals.evidence, score: level },
      timing: { ...base.signals.timing, score: level },
    },
  };
}

function row(
  conversation: CollectedConversation,
  extra: Partial<ProblemThreadInput> = {},
): ProblemThreadInput {
  return {
    workspaceId: WORKSPACE,
    conversation,
    resolution: "open",
    score: scoreWith(0.5),
    ...extra,
  };
}

function stripeThread(
  slug: string,
  platform: "reddit" | "forum" | "hn",
  marker: string,
  extra: Partial<ProblemThreadInput> = {},
  hoursAgo = 2,
): ProblemThreadInput {
  const url =
    platform === "reddit"
      ? `https://reddit.com/r/stripe/comments/${slug}/webhook`
      : platform === "hn"
        ? `https://news.ycombinator.com/item?id=${slug}`
        : `https://forum.example.com/t/stripe-${slug}`;
  return row(
    conv({
      url,
      title: `Stripe webhook signature validation issue ${marker}`,
      text: `Stripe webhook signature validation endpoint secret rotate ${marker}`,
      postedAt: at(hoursAgo),
    }),
    extra,
  );
}

function billingThread(
  slug: string,
  extra: Partial<ProblemThreadInput> = {},
  hoursAgo = 2,
): ProblemThreadInput {
  return row(
    conv({
      url: `https://reddit.com/r/billing/comments/${slug}/invoice`,
      title: `Billing invoice checkout refund issue ${slug}`,
      text: `Billing invoice checkout refund payment customer ledger ${slug}`,
      postedAt: at(hoursAgo),
    }),
    extra,
  );
}

function dockerThread(slug: string, hoursAgo = 2): ProblemThreadInput {
  return row(
    conv({
      url: `https://reddit.com/r/docker/comments/${slug}/build`,
      title: `Docker container cache build pipeline issue ${slug}`,
      text: `Docker container cache build permission copy pipeline ${slug}`,
      postedAt: at(hoursAgo),
    }),
  );
}

type Capture = string[][];

function fakeEmbed(
  rules: Array<[RegExp, number[]]>,
  capture: Capture = [],
): SemanticEmbedFn {
  return async (texts) => {
    capture.push([...texts]);
    return texts.map((text) => {
      for (const [pattern, vector] of rules) {
        if (pattern.test(text)) return [...vector];
      }
      throw new Error(`unmapped embedding text: ${text}`);
    });
  };
}

function planWithTwoGroups(): {
  plan: ProblemGroupPlan;
  stripe: ProblemThreadInput;
  forum: ProblemThreadInput;
  billing: ProblemThreadInput;
} {
  const stripe = stripeThread("a1", "reddit", "alphaone");
  const forum = stripeThread("a2", "forum", "betatwo");
  const billing = billingThread("b1");
  const plan = groupProblemThreads([stripe, forum, billing], OPTIONS);
  expect(plan.groups).toHaveLength(2);
  return { plan, stripe, forum, billing };
}

function allThreads(plan: ProblemGroupPlan) {
  return plan.groups.flatMap((group) => [
    ...(group.lead ? [group.lead] : []),
    ...group.alternatives,
  ]);
}

describe("semantic clustering", () => {
  it("merges compatible groups at/above the threshold and recomputes counts, lead and provenance", async () => {
    const a1 = stripeThread("a1", "reddit", "alphaone", { score: scoreWith(0.95) }, 1);
    const a2 = stripeThread("a2", "forum", "betatwo", { score: scoreWith(0.7) }, 2);
    const copy = row(
      conv({
        url: "https://www.reddit.com/r/stripe/comments/a1/webhook/?utm_source=feed",
        title: "Stripe webhook signature validation issue alphaone",
        text: "Stripe webhook signature validation endpoint secret rotate alphaone",
        postedAt: at(1),
      }),
      { score: scoreWith(0.4) },
    );
    const billing = billingThread("b1", { score: scoreWith(0.5) }, 1);

    const deterministic = groupProblemThreads([a1, a2, copy, billing], OPTIONS);
    expect(deterministic.groups).toHaveLength(2);
    const deterministicA = deterministic.groups.find((group) =>
      group.title.includes("Stripe"),
    )!;
    const deterministicB = deterministic.groups.find((group) =>
      group.title.includes("Billing"),
    )!;
    expect(deterministicA.independentSourceCount).toBe(2);
    expect(deterministicA.duplicateCopiesCollapsed).toBe(1);
    expect(deterministicA.openIssues).toBe(2);
    expect(deterministicB.independentSourceCount).toBe(1);

    const capture: Capture = [];
    const result = await clusterProblemGroupsSemantically(deterministic, {
      embed: fakeEmbed(
        [
          [/Stripe/i, [1, 0]],
          [/Billing/i, [0.8, 0.6]],
        ],
        capture,
      ),
    });

    expect(result.workspaceId).toBe(WORKSPACE);
    expect(result.semantic).toMatchObject({
      applied: true,
      degraded: false,
      threshold: DEFAULT_SEMANTIC_THRESHOLD,
      groupsBefore: 2,
      groupsAfter: 1,
      consideredGroups: 2,
      inputCapped: false,
      mergedClusterCount: 1,
    });
    expect(result.groups).toHaveLength(1);
    const merged = result.groups[0]!;
    expect(merged.independentSourceCount).toBe(3);
    expect(merged.openIssues).toBe(3);
    expect(merged.duplicateCopiesCollapsed).toBe(1);
    expect(merged.outcome).toBe("lead");
    expect(merged.lead?.url).toContain("/comments/a1/webhook");
    expect(merged.lead?.eligible).toBe(true);
    expect(merged.alternatives).toHaveLength(3);
    expect(merged.alternatives.map((thread) => thread.url)).toEqual(
      expect.arrayContaining([a2.conversation.url, billing.conversation.url]),
    );
    expect(merged.semanticMergedFrom).toEqual(
      [deterministicA.id, deterministicB.id].sort(),
    );
    expect(merged.id).toMatch(/^problem:[0-9a-f]{8}$/);
    expect(merged.reason.toLowerCase()).toContain("semantic");
    expect(merged.claimEvidence).toBe("unverified_user_reports");
    expect(result.stats.groups).toBe(1);
    expect(result.stats.leadGroups).toBe(1);
    expect(result.stats.researchGroups).toBe(0);
    expect(result.stats.emptyGroups).toBe(0);
    expect(result.stats.independentSources).toBe(3);
    expect(result.omitted).toEqual(deterministic.omitted);

    // One embed call, bounded text built from title/topics/constraints only.
    expect(capture).toHaveLength(1);
    expect(capture[0]).toHaveLength(2);
    for (const text of capture[0]!) {
      expect(text.length).toBeLessThanOrEqual(MAX_EMBEDDING_TEXT_CHARS);
      expect(text).toContain("Topics:");
      expect(text).toContain("Constraints:");
    }
  });

  it("keeps groups separate below the threshold and leaves them byte-for-byte equivalent", async () => {
    const { plan } = planWithTwoGroups();
    const result = await clusterProblemGroupsSemantically(plan, {
      embed: fakeEmbed([
        [/Stripe/i, [1, 0]],
        [/Billing/i, [0, 1]],
      ]),
    });

    expect(result.semantic).toMatchObject({
      applied: true,
      degraded: false,
      groupsBefore: 2,
      groupsAfter: 2,
      mergedClusterCount: 0,
    });
    expect(result.groups).toEqual(plan.groups);
    expect(result.groups.every((group) => group.semanticMergedFrom === undefined)).toBe(true);
    expect(result.stats.groups).toBe(2);
  });

  it("uses average-linkage HAC rather than single-linkage", async () => {
    const stripe = stripeThread("a1", "reddit", "alphaone");
    const billing = billingThread("b1");
    const docker = dockerThread("d1");
    const plan = groupProblemThreads([stripe, billing, docker], OPTIONS);
    expect(plan.groups).toHaveLength(3);

    // A-B = 0.6, B-C = 0.8, A-C = 0. With average linkage at 0.5:
    // B+C merges first, then average(A, BC) = (0.6 + 0) / 2 = 0.3 < 0.5.
    const result = await clusterProblemGroupsSemantically(plan, {
      threshold: 0.5,
      embed: fakeEmbed([
        [/Stripe/i, [1, 0]],
        [/Billing/i, [0.6, 0.8]],
        [/Docker/i, [0, 1]],
      ]),
    });

    expect(result.groups).toHaveLength(2);
    const stripeGroup = result.groups.find((group) => group.title.includes("Stripe"))!;
    const merged = result.groups.find((group) => group.title.includes("Billing"))!;
    expect(stripeGroup.semanticMergedFrom).toBeUndefined();
    expect(stripeGroup.independentSourceCount).toBe(1);
    expect(merged.independentSourceCount).toBe(2);
    expect(merged.semanticMergedFrom).toHaveLength(2);
    expect(merged.title).toContain("Billing");
    expect(result.semantic).toMatchObject({
      applied: true,
      groupsBefore: 3,
      groupsAfter: 2,
      mergedClusterCount: 1,
      threshold: 0.5,
    });
  });

  it("never merges groups whose constraints are incompatible even with identical embeddings", async () => {
    const node18 = row(
      conv({
        url: "https://reddit.com/r/node/comments/n18/webhook",
        title: "Stripe webhook signature validation issue node18",
        text: "Stripe webhook signature validation endpoint secret rotate node18 on Node 18",
        postedAt: at(1),
      }),
    );
    const node22 = row(
      conv({
        url: "https://reddit.com/r/node/comments/n22/webhook",
        title: "Stripe webhook signature validation issue node22",
        text: "Stripe webhook signature validation endpoint secret rotate node22 on Node 22",
        postedAt: at(1),
      }),
    );
    const plan = groupProblemThreads([node18, node22], OPTIONS);
    expect(plan.groups).toHaveLength(2);

    const result = await clusterProblemGroupsSemantically(plan, {
      embed: fakeEmbed([[/Stripe/i, [1, 0]]]),
    });

    expect(result.groups).toHaveLength(2);
    expect(result.semantic.mergedClusterCount).toBe(0);
    expect(result.groups.every((group) => group.semanticMergedFrom === undefined)).toBe(true);
    expect(result.groups.flatMap((group) => group.constraints.versions).sort()).toEqual([
      "node@18",
      "node@22",
    ]);
  });

  it("preserves platform rules, HN research-only, usefulness lead selection and workspace scope", async () => {
    const hn = stripeThread("777", "hn", "hnresearch");
    const reddit = billingThread("r1", { score: scoreWith(0.9) }, 1);
    const foreign: ProblemThreadInput = {
      workspaceId: "workspace-b",
      conversation: conv({
        url: "https://reddit.com/r/billing/comments/foreign/x",
        title: "SECRET FOREIGN TITLE",
        text: "SECRET FOREIGN BODY billing invoice",
        postedAt: at(1),
      }),
      score: scoreWith(0.9),
    };

    const result = await groupProblemThreadsSemantically([hn, reddit, foreign], OPTIONS, {
      embed: fakeEmbed([[/Stripe|Billing/i, [1, 0]]]),
    });

    expect(result.groups).toHaveLength(1);
    const merged = result.groups[0]!;
    expect(merged.outcome).toBe("lead");
    expect(merged.lead?.url).toBe(reddit.conversation.url);
    expect(merged.lead?.platform).not.toBe("hn");
    expect(merged.researchLinks).toHaveLength(1);
    expect(merged.researchLinks[0]!.platform).toBe("hn");
    expect(merged.researchLinks[0]!.platformRule.researchOnly).toBe(true);
    expect(merged.researchLinks[0]!.eligible).toBe(false);
    expect(merged.independentSourceCount).toBe(2);
    expect(result.workspaceId).toBe(WORKSPACE);
    expect(result.stats.foreignWorkspace).toBe(1);
    expect(result.omitted).not.toContainEqual(
      expect.objectContaining({ url: foreign.conversation.url }),
    );
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("SECRET FOREIGN");
    expect(serialized).not.toContain("workspace-b");
    expect(serialized).not.toContain("foreign/x");
  });

  it("falls back to the deterministic plan with an explicit degradation on every embedding failure", async () => {
    const { plan } = planWithTwoGroups();
    const badEmbeds: Array<[string, SemanticEmbedFn]> = [
      [
        "throw",
        async () => {
          throw new Error("embedding provider unavailable");
        },
      ],
      ["wrong count", async () => [[1, 0]]],
      ["empty", async () => []],
      ["ragged", async () => [[1, 0], [1, 0, 0]]],
      ["nan", async () => [[1, Number.NaN], [0, 1]]],
      ["infinity", async () => [[1, Number.POSITIVE_INFINITY], [0, 1]]],
      ["zero", async () => [[0, 0], [0, 0]]],
      [
        "non-numeric",
        async () => [[1, "x"], [0, 1]] as unknown as number[][],
      ],
      ["null", async () => null as unknown as number[][]],
    ];

    for (const [label, embed] of badEmbeds) {
      const result = await clusterProblemGroupsSemantically(plan, { embed });
      expect(result.groups, label).toEqual(plan.groups);
      expect(result.stats.groups, label).toBe(2);
      expect(result.workspaceId, label).toBe(WORKSPACE);
      expect(result.semantic, label).toMatchObject({
        applied: false,
        degraded: true,
        threshold: DEFAULT_SEMANTIC_THRESHOLD,
        groupsBefore: 2,
        groupsAfter: 2,
        consideredGroups: 2,
        inputCapped: false,
        mergedClusterCount: 0,
      });
      expect(result.semantic.degradedReason, label).toBeTruthy();
    }
  });

  it("is deterministic independent of input and plan ordering", async () => {
    const stripe = stripeThread("a1", "reddit", "alphaone");
    const billing = billingThread("b1");
    const docker = dockerThread("d1");
    const rules: Array<[RegExp, number[]]> = [
      [/Stripe/i, [1, 0]],
      [/Billing/i, [0.8, 0.6]],
      [/Docker/i, [0.6, 0.8]],
    ];

    const forward = groupProblemThreads([stripe, billing, docker], OPTIONS);
    const reversed = groupProblemThreads([docker, billing, stripe], OPTIONS);
    const captureForward: Capture = [];
    const captureReversed: Capture = [];
    const forwardResult = await clusterProblemGroupsSemantically(forward, {
      embed: fakeEmbed(rules, captureForward),
    });
    const reversedResult = await clusterProblemGroupsSemantically(reversed, {
      embed: fakeEmbed(rules, captureReversed),
    });
    expect(forwardResult).toEqual(reversedResult);
    expect(captureForward).toEqual(captureReversed);

    const shuffledPlan: ProblemGroupPlan = {
      ...forward,
      groups: [...forward.groups].reverse(),
    };
    const viaShuffledPlan = await clusterProblemGroupsSemantically(shuffledPlan, {
      embed: fakeEmbed(rules),
    });
    const viaInputs = await groupProblemThreadsSemantically([stripe, billing, docker], OPTIONS, {
      embed: fakeEmbed(rules),
    });
    expect(viaShuffledPlan).toEqual(forwardResult);
    expect(viaInputs).toEqual(forwardResult);
  });

  it("caps clustering input at MAX_SEMANTIC_GROUPS and reports the cap honestly", async () => {
    const basePlan = groupProblemThreads([stripeThread("a1", "reddit", "alphaone")], OPTIONS);
    const baseGroup = basePlan.groups[0]!;
    const total = MAX_SEMANTIC_GROUPS + 1;
    const groups = Array.from({ length: total }, (_, index) => ({
      ...baseGroup,
      id: `problem:${index.toString(16).padStart(8, "0")}`,
      title:
        index === 0
          ? `Stripe ${"X".repeat(5_000)}`
          : `Synthetic topic ${index}`,
      sharedTopics: [`topic${index}`],
      constraints: { versions: [], errors: [], environments: [] },
      reason: "Synthetic group.",
      semanticMergedFrom: undefined,
    }));
    const plan: ProblemGroupPlan = {
      ...basePlan,
      groups,
      stats: { ...basePlan.stats, groups: total },
    };

    let capturedTexts: string[] = [];
    const embed: SemanticEmbedFn = async (texts) => {
      capturedTexts = [...texts];
      return texts.map((_, i) =>
        Array.from({ length: texts.length }, (__, j) => (i === j ? 1 : 0)),
      );
    };

    const result = await clusterProblemGroupsSemantically(plan, { embed });

    expect(result.semantic).toMatchObject({
      applied: true,
      degraded: false,
      groupsBefore: total,
      groupsAfter: total,
      consideredGroups: MAX_SEMANTIC_GROUPS,
      inputCapped: true,
      mergedClusterCount: 0,
    });
    expect(result.groups).toHaveLength(total);
    expect(capturedTexts).toHaveLength(MAX_SEMANTIC_GROUPS);
    for (const text of capturedTexts) {
      expect(text.length).toBeLessThanOrEqual(MAX_EMBEDDING_TEXT_CHARS);
    }
    expect(capturedTexts[0]).not.toHaveLength(5_000);
    expect(capturedTexts[0]).toContain("Topics:");
    expect(capturedTexts[0]).toContain("Constraints:");
  });
});
