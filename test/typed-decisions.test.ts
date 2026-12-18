import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectedConversation } from "@/lib/collectors/types";
import {
  decideQuestions,
  resolveDecisionModelId,
  type DecideFn,
  type DecisionAnswer,
} from "@/lib/ai/decision";
import {
  SCORER_VERSION,
  SIGNAL_WEIGHTS,
  type ProductProfile,
  type SignalName,
} from "@/lib/scoring/five-signals";
import {
  DEFAULT_DRAFTABLE_THRESHOLD,
  TYPED_SCORER_VERSION,
  createTypedDecisionScorer,
  scoreConversationTyped,
} from "@/lib/scoring/typed-decisions";

const mocks = vi.hoisted(() => ({
  experimentalDecide: vi.fn(async (): Promise<unknown> => {
    throw new Error("live decision call is not allowed in tests");
  }),
  decisionModel: vi.fn((): unknown => {
    throw new Error("live decision model is not allowed in tests");
  }),
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return { ...actual, experimental_decide: mocks.experimentalDecide };
});

vi.mock("@neon/ai-sdk-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@neon/ai-sdk-provider")>();
  return {
    ...actual,
    neon: { ...actual.neon, decisionModel: mocks.decisionModel },
  };
});

beforeEach(() => {
  mocks.experimentalDecide.mockClear();
  mocks.decisionModel.mockClear();
});

const NOW = Date.parse("2026-11-08T09:00:00.000Z");

const profile: ProductProfile = {
  name: "Vantage",
  keywords: ["dev tools", "go-to-market", "seo"],
  competitorNames: ["Ahrefs"],
};

function conversation(
  overrides: Partial<CollectedConversation> = {},
): CollectedConversation {
  return {
    url: "https://news.ycombinator.com/item?id=1",
    title: "Looking for a go-to-market tool for dev tools",
    text: "How do I find developers asking for tools like mine? Looking for recommendations.",
    postedAt: "2026-11-08T08:00:00.000Z",
    metrics: { likes: 5, replies: 4, reposts: 1 },
    provenance: { provider: "firecrawl_search", sourceType: "web_search", mocked: false },
    ...overrides,
  };
}

function answers(overrides: Record<string, DecisionAnswer> = {}) {
  return {
    fit: { type: "score", score: 3 } as DecisionAnswer,
    intent: { type: "score", score: 2 } as DecisionAnswer,
    evidence: { type: "score", score: 1 } as DecisionAnswer,
    momentum: { type: "score", score: 4 } as DecisionAnswer,
    timing: { type: "score", score: 2 } as DecisionAnswer,
    draftable: { type: "boolean", probability: 0.7 } as DecisionAnswer,
    ...overrides,
  };
}

describe("typed decision five-signal scorer", () => {
  it("asks all five score questions and draftability in ONE decide call with profile and conversation state", async () => {
    const decide = vi.fn<DecideFn>(async () => ({ answers: answers() }));

    await scoreConversationTyped(conversation(), profile, {
      decide,
      now: NOW,
      draftableThreshold: 0.65,
    });

    expect(decide).toHaveBeenCalledTimes(1);
    expect(mocks.experimentalDecide).not.toHaveBeenCalled();
    expect(mocks.decisionModel).not.toHaveBeenCalled();
    const call = decide.mock.calls[0][0];
    expect(Object.keys(call.questions).sort()).toEqual(
      ["draftable", "evidence", "fit", "intent", "momentum", "timing"],
    );
    for (const name of ["fit", "intent", "evidence", "momentum", "timing"] as const) {
      const question = call.questions[name];
      expect(question?.type).toBe("score");
      if (question?.type === "score") {
        expect(Array.isArray(question.criteria)).toBe(true);
        expect(question.criteria.length).toBeGreaterThanOrEqual(2);
      }
    }
    expect(call.questions.draftable?.type).toBe("boolean");
    expect(call.state).toMatchObject({
      conversation: {
        url: "https://news.ycombinator.com/item?id=1",
        title: "Looking for a go-to-market tool for dev tools",
        text: "How do I find developers asking for tools like mine? Looking for recommendations.",
      },
      profile: {
        name: "Vantage",
        keywords: ["dev tools", "go-to-market", "seo"],
        competitorNames: ["Ahrefs"],
      },
    });
  });

  it("normalizes fractional score levels to 0..1 and computes the weighted overall", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: answers({
        fit: { type: "score", score: 4 },
        intent: { type: "score", score: 2 },
        evidence: { type: "score", score: 1 },
        momentum: { type: "score", score: 0 },
        timing: { type: "score", score: 3 },
      }),
    }));

    const result = await scoreConversationTyped(conversation(), profile, {
      decide,
      now: NOW,
    });

    // 5 ordered levels -> level index divided by 4.
    expect(result.signals.fit.score).toBe(1);
    expect(result.signals.intent.score).toBe(0.5);
    expect(result.signals.evidence.score).toBe(0.25);
    expect(result.signals.momentum.score).toBe(0);
    expect(result.signals.timing.score).toBe(0.75);
    const expectedOverall = (Object.keys(SIGNAL_WEIGHTS) as SignalName[]).reduce(
      (sum, name) => sum + result.signals[name].score * SIGNAL_WEIGHTS[name],
      0,
    );
    expect(result.overall).toBeCloseTo(expectedOverall, 3);
    expect(result.scorerVersion).toBe(TYPED_SCORER_VERSION);
    expect(result.scorerVersion).not.toBe(SCORER_VERSION);
  });

  it("flips draftable at the same probability when the threshold changes", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: answers({ draftable: { type: "boolean", probability: 0.7 } }),
    }));

    const permissive = await scoreConversationTyped(conversation(), profile, {
      decide,
      draftableThreshold: 0.65,
    });
    const strict = await scoreConversationTyped(conversation(), profile, {
      decide,
      draftableThreshold: 0.8,
    });

    expect(permissive.draftable).toBe(true);
    expect(strict.draftable).toBe(false);
    expect(decide).toHaveBeenCalledTimes(2);
    expect(DEFAULT_DRAFTABLE_THRESHOLD).toBe(0.65);
  });

  it("builds safe rationales from typed numbers only, never provider bodies", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: answers({
        fit: {
          type: "score",
          score: 3,
          probabilities: { "0": 0, "1": 0, "2": 0.2, "3": 0.6, "4": 0.2 },
        },
      }),
      providerMetadata: { rawBody: "SECRET_PROVIDER_BODY" },
    } as unknown as { answers: Record<string, DecisionAnswer> }));

    const result = await scoreConversationTyped(conversation(), profile, { decide });

    for (const signal of Object.values(result.signals)) {
      expect(signal.rationale).not.toContain("SECRET_PROVIDER_BODY");
      expect(signal.rationale.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify(result)).not.toContain("SECRET_PROVIDER_BODY");
  });

  it("throws safely when the decision call fails or returns a refusal/malformed answer", async () => {
    const failing = vi.fn<DecideFn>(async () => {
      throw new Error("provider raw body SECRET_BODY");
    });
    await expect(
      scoreConversationTyped(conversation(), profile, { decide: failing }),
    ).rejects.toThrow(/Decision model call failed/);
    await expect(
      scoreConversationTyped(conversation(), profile, { decide: failing }),
    ).rejects.not.toThrow(/SECRET_BODY/);

    const refusing = vi.fn<DecideFn>(async () => ({
      answers: answers({ intent: { type: "refusal" } }),
    }));
    await expect(
      scoreConversationTyped(conversation(), profile, { decide: refusing }),
    ).rejects.toThrow(/intent/);

    const malformed = vi.fn<DecideFn>(async () => ({
      answers: answers({ draftable: { type: "boolean", probability: Number.NaN } }),
    }));
    await expect(
      scoreConversationTyped(conversation(), profile, { decide: malformed }),
    ).rejects.toThrow(/draftable/);
  });

  it("resolves the decision model id with env override and default", () => {
    expect(resolveDecisionModelId(undefined, {})).toBe("typesafeai-jev-1-14-0");
    expect(
      resolveDecisionModelId(undefined, { VANTAGE_DECISION_MODEL: "openjev-qwen35-4b" }),
    ).toBe("openjev-qwen35-4b");
    expect(resolveDecisionModelId(" explicit-model ", { VANTAGE_DECISION_MODEL: "x" })).toBe(
      "explicit-model",
    );
  });

  it("returns per-question refusal answers from the gateway for callers to reject", async () => {
    mocks.decisionModel.mockReturnValueOnce("decision:model");
    mocks.experimentalDecide.mockResolvedValueOnce({
      answers: { a: { type: "refusal" } },
    });

    const result = await decideQuestions({
      state: { example: true },
      questions: {
        a: {
          type: "boolean",
          instructions: "Is it so?",
          criteria: { true: "Yes.", false: "No." },
        },
      },
    });

    expect(result.answers.a).toEqual({ type: "refusal" });
  });

  it("exposes an injectable typed scorer seam without live calls", async () => {
    const decide = vi.fn<DecideFn>(async () => ({ answers: answers() }));
    const scorer = createTypedDecisionScorer({ decide });
    expect(scorer.version).toBe(TYPED_SCORER_VERSION);
    const result = await scorer.score(conversation(), profile);
    expect(result.scorerVersion).toBe(TYPED_SCORER_VERSION);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(mocks.experimentalDecide).not.toHaveBeenCalled();
  });
});
