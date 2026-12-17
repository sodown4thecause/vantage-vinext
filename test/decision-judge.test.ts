import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DecideFn, DecisionAnswer } from "@/lib/ai/decision";
import { evaluateAbstentionGate, type ResidualJudgeInput } from "@/lib/gate/abstention-gate";
import { createDecisionJudge } from "@/lib/gate/decision-judge";

const mocks = vi.hoisted(() => ({
  experimentalDecide: vi.fn(async () => {
    throw new Error("live decision call is not allowed in tests");
  }),
  decisionModel: vi.fn(() => {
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

function input(overrides: Partial<ResidualJudgeInput> = {}): ResidualJudgeInput {
  return {
    platform: "reddit",
    community: "r/SaaS",
    threadId: "t3_abc123",
    title: "How do you keep tokens valid during a migration?",
    body: "We're moving auth providers and existing tokens keep expiring. Any concrete workaround?",
    author: "op_user",
    flair: null,
    opReplies: ["Still broken after the update."],
    ageHours: 3,
    ...overrides,
  };
}

function answers(overrides: Record<string, DecisionAnswer> = {}) {
  return {
    alreadyAnswered: { type: "boolean", probability: 0.1 } as DecisionAnswer,
    liveOpening: { type: "boolean", probability: 0.9 } as DecisionAnswer,
    founderCanAdd: { type: "boolean", probability: 0.8 } as DecisionAnswer,
    concreteEvidence: { type: "boolean", probability: 0.7 } as DecisionAnswer,
    ...overrides,
  };
}

describe("createDecisionJudge", () => {
  it("asks all boolean questions in ONE decide call and strips metrics from the model state", async () => {
    const decide = vi.fn<DecideFn>(async () => ({ answers: answers() }));
    const judge = createDecisionJudge({ threshold: 0.5, decide });

    const noisy = {
      ...input(),
      metrics: { likes: 9999, views: 120000, upvotes: 500 },
    } as ResidualJudgeInput & { metrics: Record<string, number> };
    await judge(noisy);

    expect(decide).toHaveBeenCalledTimes(1);
    expect(mocks.experimentalDecide).not.toHaveBeenCalled();
    expect(mocks.decisionModel).not.toHaveBeenCalled();
    const call = decide.mock.calls[0][0];
    for (const question of Object.values(call.questions)) {
      expect(question.type).toBe("boolean");
    }
    expect(call.state).toEqual({
      platform: "reddit",
      community: "r/SaaS",
      threadId: "t3_abc123",
      title: "How do you keep tokens valid during a migration?",
      body: "We're moving auth providers and existing tokens keep expiring. Any concrete workaround?",
      author: "op_user",
      flair: null,
      opReplies: ["Still broken after the update."],
      ageHours: 3,
    });
    const serialized = JSON.stringify(call.state);
    expect(serialized).not.toContain("metrics");
    expect(serialized).not.toContain("9999");
    expect(serialized).not.toContain("likes");
  });

  it("flips the verdict at the same probabilities when the threshold changes", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: answers({
        alreadyAnswered: { type: "boolean", probability: 0.2 },
        liveOpening: { type: "boolean", probability: 0.7 },
        founderCanAdd: { type: "boolean", probability: 0.7 },
        concreteEvidence: { type: "boolean", probability: 0.8 },
      }),
    }));

    const permissive = createDecisionJudge({ threshold: 0.6, decide });
    const strict = createDecisionJudge({ threshold: 0.9, decide });

    expect((await permissive(input())).decision).toBe("surface");
    const strictVerdict = await strict(input());
    expect(strictVerdict.decision).toBe("skip");
    expect(strictVerdict.reason).toBe("no-concrete-opening");
  });

  it("maps boolean outcomes to each skip reason and to surface", async () => {
    const cases: {
      overrides: Record<string, DecisionAnswer>;
      decision: "surface" | "skip";
      reason?: string;
    }[] = [
      {
        overrides: { alreadyAnswered: { type: "boolean", probability: 0.8 } },
        decision: "skip",
        reason: "already-answered",
      },
      {
        overrides: { liveOpening: { type: "boolean", probability: 0.2 } },
        decision: "skip",
        reason: "no-concrete-opening",
      },
      {
        overrides: { founderCanAdd: { type: "boolean", probability: 0.2 } },
        decision: "skip",
        reason: "nothing-new-from-this-founder",
      },
      {
        overrides: { concreteEvidence: { type: "boolean", probability: 0.2 } },
        decision: "skip",
        reason: "insufficient-evidence",
      },
      { overrides: {}, decision: "surface" },
    ];

    for (const testCase of cases) {
      const decide = vi.fn<DecideFn>(async () => ({
        answers: answers(testCase.overrides),
      }));
      const judge = createDecisionJudge({ threshold: 0.5, decide });
      const verdict = await judge(input());
      expect(verdict.decision).toBe(testCase.decision);
      expect(verdict.reason).toBe(testCase.reason);
      expect(verdict.rationale.length).toBeGreaterThan(0);
      expect(decide).toHaveBeenCalledTimes(1);
    }
  });

  it("wires into evaluateAbstentionGate and fails open on safe judge errors", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: answers({ alreadyAnswered: { type: "boolean", probability: 0.9 } }),
    }));
    const enforce = await evaluateAbstentionGate(
      {
        platform: "reddit",
        community: "r/SaaS",
        threadId: "t3_abc123",
        title: "How do you keep tokens valid during a migration?",
        body: "We're moving auth providers and existing tokens keep expiring. Any concrete workaround?",
        author: "op_user",
        flair: null,
        opReplies: [],
        ageHours: 3,
        metrics: { likes: 9999 },
      },
      { mode: "enforce", explorationRate: 0, judge: createDecisionJudge({ threshold: 0.5, decide }) },
    );
    expect(enforce.decision).toBe("skip");
    expect(enforce.reason).toBe("already-answered");

    const failing = createDecisionJudge({
      threshold: 0.5,
      decide: vi.fn<DecideFn>(async () => {
        throw new Error("provider raw body SECRET_BODY");
      }),
    });
    await expect(failing(input())).rejects.toThrow(/Decision judge failed/);
    await expect(failing(input())).rejects.not.toThrow(/SECRET_BODY/);
  });

  it("rejects invalid thresholds and malformed answers with safe errors", async () => {
    expect(() => createDecisionJudge({ threshold: Number.NaN })).toThrow(RangeError);
    expect(() => createDecisionJudge({ threshold: 1.5 })).toThrow(RangeError);

    const refusing = createDecisionJudge({
      threshold: 0.5,
      decide: vi.fn<DecideFn>(async () => ({
        answers: answers({ liveOpening: { type: "refusal" } }),
      })),
    });
    await expect(refusing(input())).rejects.toThrow(/liveOpening/);
  });
});
