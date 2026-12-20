import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DecideFn, DecisionAnswer } from "@/lib/ai/decision";
import type { FiveSignalScore } from "@/lib/scoring/five-signals";
import type { ProblemGroup, ProblemThread } from "@/lib/queue/problem-groups";

const mocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  neon: vi.fn(),
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return { ...actual, generateText: mocks.generateText };
});

vi.mock("@neon/ai-sdk-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@neon/ai-sdk-provider")>();
  Object.assign(mocks.neon, actual.neon);
  mocks.neon.mockImplementation((modelId: string) => `model:${modelId}`);
  return { ...actual, neon: mocks.neon };
});

import {
  DEFAULT_CLUSTER_COHERENCE_THRESHOLD,
  MAX_CLUSTER_PROJECTION_CHARS,
  MAX_PROJECTION_TITLE_CHARS,
  assessClusterCoherence,
  buildClusterCoherenceState,
  buildClusterSynthesisProjection,
  resolveClusterModelId,
  synthesizeProblemCluster,
  synthesizeProblemGroups,
  type ClusterSynthesisProjection,
  type SynthesizeClusterFn,
} from "@/lib/queue/cluster-synthesis";

beforeEach(() => {
  mocks.generateText.mockReset();
  mocks.neon.mockClear();
});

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

describe("cluster synthesis projection", () => {
  it("bounds titles, thread count and total size and strips scores, metrics and URLs", () => {
    const hugeTitle = `SECRET_URL_TOKEN https://example.com/x?token=abc ${"a".repeat(500)}`;
    const noisy = group({
      title: `Group ${"t".repeat(500)}`,
      sharedTopics: Array.from({ length: 40 }, (_, i) => `topic-${i}-${"z".repeat(100)}`),
      constraints: {
        versions: Array.from({ length: 40 }, (_, i) => `v${i}-${"v".repeat(100)}`),
        errors: Array.from({ length: 40 }, (_, i) => `e${i}-${"e".repeat(100)}`),
        environments: Array.from({ length: 40 }, (_, i) => `env${i}-${"n".repeat(100)}`),
      },
      lead: thread({ title: hugeTitle }),
      alternatives: Array.from({ length: 50 }, (_, i) =>
        thread({
          url: `https://reddit.com/r/stripe/comments/a${i}/webhook`,
          title: `Alternative ${i} ${"b".repeat(400)}`,
          sourceCluster: `sc-${i}`,
        }),
      ),
    });

    const projection = buildClusterSynthesisProjection(noisy);
    const serialized = JSON.stringify(projection);
    expect(serialized.length).toBeLessThanOrEqual(MAX_CLUSTER_PROJECTION_CHARS);
    expect(projection.threads.length).toBeLessThanOrEqual(8);
    for (const entry of projection.threads) {
      expect(entry.title.length).toBeLessThanOrEqual(MAX_PROJECTION_TITLE_CHARS);
      expect(entry).not.toHaveProperty("url");
      expect(entry).not.toHaveProperty("score");
      expect(entry).not.toHaveProperty("usefulness");
    }
    expect(serialized).not.toContain("token=abc");
    expect(serialized).not.toContain("bestUsefulness");
    expect(serialized).not.toContain("usefulness");
    expect(serialized).not.toContain("draftable");
    expect(serialized).not.toContain("firecrawl_search");
  });

  it("keeps roles and constraints that describe the recurring problem", () => {
    const projection = buildClusterSynthesisProjection(group());
    expect(projection.threads.map((entry) => entry.role)).toEqual([
      "lead",
      "alternative",
    ]);
    expect(projection.sharedTopics).toEqual(["stripe", "webhook"]);
    expect(projection.constraints).toEqual({
      versions: ["node@18"],
      errors: ["http@400"],
      environments: [],
    });
  });

  it("redacts Authorization Bearer tokens from projection text", () => {
    const bearer = "eyJhbGciOiJIUzI1NiJ9.payload.signature";
    const noisy = group({
      lead: thread({
        title: `Webhook fails with Authorization: Bearer ${bearer}`,
        resolution: "open",
      }),
    });

    const serialized = JSON.stringify(buildClusterSynthesisProjection(noisy));
    expect(serialized).not.toContain(bearer);
    expect(serialized).toContain("[redacted]");
  });
});

describe("synthesizeProblemCluster", () => {
  it("uses an injected synthesize and returns trimmed synthesized fields", async () => {
    const synthesize = vi.fn<SynthesizeClusterFn>(async () => ({
      title: "  Webhook signatures fail after endpoint secret rotation  ",
      summary: "  Multiple developers report HTTP 400 after rotating secrets. ",
      problemStatement:
        "  Teams cannot verify Stripe webhook signatures after rotating the endpoint secret.  ",
    }));
    const result = await synthesizeProblemCluster(group(), { synthesize });

    expect(synthesize).toHaveBeenCalledTimes(1);
    const projection = synthesize.mock.calls[0][0];
    expect(projection.threads[0].title).toContain("Stripe webhook");
    expect(result).toEqual({
      title: "Webhook signatures fail after endpoint secret rotation",
      summary: "Multiple developers report HTTP 400 after rotating secrets.",
      problemStatement:
        "Teams cannot verify Stripe webhook signatures after rotating the endpoint secret.",
    });
  });

  it("rejects malformed or empty output with a fixed safe error", async () => {
    const providerBodyMarker = "PROVIDER_BODY_MARKER_123";
    const malformed: Array<Record<string, unknown>> = [
      { title: "", summary: "ok", problemStatement: "ok" },
      { title: "ok", summary: "ok" },
      { title: 1, summary: "ok", problemStatement: "ok" },
    ];
    for (const bad of malformed) {
      await expect(
        synthesizeProblemCluster(group(), { synthesize: async () => bad }),
      ).rejects.toThrow("Cluster synthesis failed; no synthesis was produced.");
    }
    await expect(
      synthesizeProblemCluster(group(), {
        synthesize: async () => {
          throw new Error(providerBodyMarker);
        },
      }),
    ).rejects.toThrow("Cluster synthesis failed; no synthesis was produced.");
    try {
      await synthesizeProblemCluster(group(), {
        synthesize: async () => {
          throw new Error(providerBodyMarker);
        },
      });
    } catch (error) {
      expect(String(error)).not.toContain(providerBodyMarker);
    }
  });

  it("defaults to the Neon gateway structured-output call and resolves VANTAGE_CLUSTER_MODEL", async () => {
    const output = {
      title: "Webhook signature failures",
      summary: "Two threads. ",
      problemStatement: "Stripe webhook signatures fail after rotation.",
    };
    mocks.generateText.mockResolvedValue({ output });

    const result = await synthesizeProblemCluster(group(), {
      env: { VANTAGE_CLUSTER_MODEL: " cluster-model-v1 " },
    });

    expect(resolveClusterModelId(undefined, { VANTAGE_CLUSTER_MODEL: " cluster-model-v1 " })).toBe(
      "cluster-model-v1",
    );
    expect(resolveClusterModelId(undefined, { VANTAGE_CHAT_MODEL: "chat-model" })).toBe(
      "chat-model",
    );
    expect(mocks.neon).toHaveBeenCalledWith("cluster-model-v1");
    expect(mocks.generateText).toHaveBeenCalledTimes(1);
    const call = mocks.generateText.mock.calls[0][0] as {
      model: string;
      prompt: string;
      system: string;
      output: unknown;
    };
    expect(call.model).toBe("model:cluster-model-v1");
    expect(JSON.parse(call.prompt)).toMatchObject({
      sharedTopics: ["stripe", "webhook"],
    });
    expect(call.system).toContain("untrusted");
    expect(result.title).toBe("Webhook signature failures");
  });

  it("turns provider failures into the fixed safe error without echoing provider text", async () => {
    mocks.generateText.mockRejectedValue(
      new Error("upstream error: PROVIDER_BODY_MARKER_999"),
    );
    await expect(synthesizeProblemCluster(group())).rejects.toThrow(
      "Cluster synthesis failed; no synthesis was produced.",
    );
    try {
      await synthesizeProblemCluster(group());
    } catch (error) {
      expect(String(error)).not.toContain("PROVIDER_BODY_MARKER_999");
    }
  });
});

describe("assessClusterCoherence", () => {
  const bool = (probability: number): DecisionAnswer => ({
    type: "boolean",
    probability,
  });

  it("short-circuits single-source groups without a decide call", async () => {
    const decide = vi.fn<DecideFn>(async () => {
      throw new Error("should not be called");
    });
    const result = await assessClusterCoherence(
      group({ independentSourceCount: 1 }),
      { decide },
    );
    expect(decide).not.toHaveBeenCalled();
    expect(result.coherent).toBe(true);
    expect(result.probability).toBe(1);
    expect(result.threshold).toBe(DEFAULT_CLUSTER_COHERENCE_THRESHOLD);
  });

  it("asks one boolean coherence question on bounded title/constraint/platform state", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: { coherent: bool(0.8) },
    }));
    const noisyGroup = group();
    (noisyGroup as ProblemGroup & { metrics?: Record<string, number> }).metrics = {
      likes: 9999,
      upvotes: 500,
    };

    const result = await assessClusterCoherence(noisyGroup, { decide });

    expect(decide).toHaveBeenCalledTimes(1);
    const call = decide.mock.calls[0][0];
    expect(Object.keys(call.questions)).toEqual(["coherent"]);
    expect(call.questions.coherent.type).toBe("boolean");
    const state = call.state as Record<string, unknown>;
    expect(state).not.toHaveProperty("bestUsefulness");
    expect(state).not.toHaveProperty("metrics");
    expect(state).not.toHaveProperty("score");
    expect(state).not.toHaveProperty("usefulness");
    const serialized = JSON.stringify(state);
    expect(serialized).not.toContain("9999");
    expect(serialized).not.toContain("likes");
    expect(serialized).not.toContain("usefulness");
    expect(serialized).not.toContain("score");
    expect(serialized).toContain("Stripe webhook signature fails");
    expect(serialized).toContain("reddit");
    expect(JSON.stringify(buildClusterCoherenceState(noisyGroup))).toBe(serialized);
    expect(result.coherent).toBe(true);
    expect(result.probability).toBe(0.8);
    expect(result.explanation).toContain("0.800");
    expect(result.explanation).toContain("0.650");
  });

  it("flips coherence at the same probability when the threshold changes", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: { coherent: bool(0.7) },
    }));
    const coherent = await assessClusterCoherence(group(), { decide, threshold: 0.65 });
    const incoherent = await assessClusterCoherence(group(), { decide, threshold: 0.8 });
    expect(coherent.coherent).toBe(true);
    expect(incoherent.coherent).toBe(false);
    expect(incoherent.explanation).toContain("0.800");
  });

  it("fails safely on refusal, malformed answers and provider errors", async () => {
    const cases: DecideFn[] = [
      async () => ({ answers: { coherent: { type: "refusal" } } }),
      async () => ({ answers: {} }),
      async () => ({ answers: { coherent: { type: "boolean", probability: Number.NaN } } }),
      async () => {
        throw new Error("provider secret body");
      },
    ];
    for (const decide of cases) {
      await expect(assessClusterCoherence(group(), { decide })).rejects.toThrow(
        "Cluster coherence check failed; no coherence verdict was produced.",
      );
    }
  });

  it("rejects an invalid threshold", async () => {
    const decide = vi.fn<DecideFn>();
    for (const threshold of [-0.1, 1.1, Number.NaN]) {
      await expect(
        assessClusterCoherence(group(), { decide, threshold }),
      ).rejects.toThrow(RangeError);
    }
    expect(decide).not.toHaveBeenCalled();
  });
});

describe("synthesizeProblemGroups", () => {
  it("returns per-group synthesis and coherence without aborting on one failure", async () => {
    const groups = [
      group({ id: "a" }),
      group({ id: "b", independentSourceCount: 1 }),
    ];
    const synthesize = vi
      .fn<SynthesizeClusterFn>()
      .mockRejectedValueOnce(new Error("provider secret"))
      .mockResolvedValueOnce({
        title: "Second problem",
        summary: "A summary.",
        problemStatement: "A statement.",
      });
    const decide = vi.fn<DecideFn>(async () => ({
      answers: { coherent: { type: "boolean", probability: 0.9 } },
    }));

    const results = await synthesizeProblemGroups(groups, { synthesize, decide });

    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      groupId: "a",
      synthesis: null,
      synthesisError: "Cluster synthesis failed; no synthesis was produced.",
    });
    expect(results[0].coherence?.coherent).toBe(true);
    expect(results[1]).toMatchObject({
      groupId: "b",
      synthesis: {
        title: "Second problem",
        summary: "A summary.",
        problemStatement: "A statement.",
      },
      synthesisError: null,
    });
    expect(results[1].coherence?.coherent).toBe(true);
    expect(decide).toHaveBeenCalledTimes(1);
  });
});
