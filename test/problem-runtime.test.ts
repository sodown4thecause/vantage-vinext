import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PROBLEM_MODEL_ANALYSIS_ENV,
  createProblemRuntimeDeps,
  problemModelAnalysisEnabled,
  resolveProblemRuntimeDeps,
} from "@/lib/queue/problem-runtime";
import {
  getProblemFindingSummary,
} from "@/lib/workspace/problem-findings";
import { DEV_WORKSPACE_ID } from "@/lib/workspace/access";

const mocks = vi.hoisted(() => ({
  embedTexts: vi.fn(async (texts: string[]) =>
    texts.map(() => [1, 0] as number[]),
  ),
  generateText: vi.fn(async (): Promise<unknown> => {
    throw new Error("live synthesis must not run in tests");
  }),
  experimentalDecide: vi.fn(async (): Promise<unknown> => {
    throw new Error("live decisions must not run in tests");
  }),
  neon: vi.fn((modelId: string) => `model:${modelId}`),
  decisionModel: vi.fn((modelId: string) => `decision:${modelId}`),
}));

vi.mock("@/lib/rag/embed", () => ({
  embedTexts: mocks.embedTexts,
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: mocks.generateText,
    experimental_decide: mocks.experimentalDecide,
  };
});

vi.mock("@neon/ai-sdk-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@neon/ai-sdk-provider")>();
  return {
    ...actual,
    neon: Object.assign(mocks.neon, { decisionModel: mocks.decisionModel }),
  };
});

const NOW = new Date("2026-12-17T12:00:00.000Z");

beforeEach(() => {
  mocks.embedTexts.mockClear();
  mocks.generateText.mockClear();
  mocks.experimentalDecide.mockClear();
  vi.stubEnv("VANTAGE_BACKEND", "memory");
  vi.stubEnv(PROBLEM_MODEL_ANALYSIS_ENV, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("problem runtime adapters", () => {
  it("wires Workers AI embeddings by default and leaves model synthesis opt-in", async () => {
    const deps = createProblemRuntimeDeps({ env: {} });

    expect(typeof deps.embed).toBe("function");
    expect(deps.synthesize).toBeUndefined();
    expect(deps.decide).toBeUndefined();
    expect(deps.decisionModelId).toBeUndefined();

    await expect(deps.embed!(["one", "two"])).resolves.toEqual([
      [1, 0],
      [1, 0],
    ]);
    expect(mocks.embedTexts).toHaveBeenCalledWith(["one", "two"]);
    expect(mocks.generateText).not.toHaveBeenCalled();
    expect(mocks.experimentalDecide).not.toHaveBeenCalled();
  });

  it("enables Neon synthesis and coherence only behind the explicit env gate", () => {
    expect(problemModelAnalysisEnabled({})).toBe(false);
    expect(problemModelAnalysisEnabled({ [PROBLEM_MODEL_ANALYSIS_ENV]: "true" })).toBe(
      true,
    );
    expect(problemModelAnalysisEnabled({ [PROBLEM_MODEL_ANALYSIS_ENV]: "1" })).toBe(
      true,
    );

    const deps = createProblemRuntimeDeps({
      env: {
        [PROBLEM_MODEL_ANALYSIS_ENV]: "true",
        VANTAGE_CLUSTER_MODEL: "cluster-model",
        VANTAGE_DECISION_MODEL: "decision-model",
      },
    });

    expect(typeof deps.synthesize).toBe("function");
    expect(typeof deps.decide).toBe("function");
    expect(deps.decisionModelId).toBe("decision-model");
    // Creating the adapters must not make a live call.
    expect(mocks.generateText).not.toHaveBeenCalled();
    expect(mocks.experimentalDecide).not.toHaveBeenCalled();
  });

  it("lets explicit caller/test dependencies override runtime defaults", () => {
    const embed = vi.fn(async (texts: string[]) => texts.map(() => [0, 1]));
    const synthesize = vi.fn(async () => ({
      title: "Override",
      summary: "Override summary.",
      problemStatement: "Override statement.",
    }));
    const decide = vi.fn(async () => ({ answers: {} }));

    const deps = resolveProblemRuntimeDeps(
      { embed, synthesize, decide },
      { [PROBLEM_MODEL_ANALYSIS_ENV]: "false" },
    );

    expect(deps.embed).toBe(embed);
    expect(deps.synthesize).toBe(synthesize);
    expect(deps.decide).toBe(decide);
  });

  it("uses runtime embedding in the workspace findings service without live model calls", async () => {
    const summary = await getProblemFindingSummary(DEV_WORKSPACE_ID, {
      now: NOW.getTime(),
    });

    expect(summary.groups.length).toBeGreaterThanOrEqual(1);
    expect(mocks.embedTexts).toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
    expect(mocks.experimentalDecide).not.toHaveBeenCalled();
  });

  it("runs synthesis and coherence through the gated gateway adapters", async () => {
    vi.stubEnv(PROBLEM_MODEL_ANALYSIS_ENV, "true");
    mocks.generateText.mockResolvedValue({
      output: {
        title: "Stripe webhook signature validation",
        summary: "Recurring Stripe webhook signature validation failure.",
        problemStatement: "Validation fails after secret rotation.",
      },
    });
    mocks.experimentalDecide.mockResolvedValue({
      answers: {
        coherent: { type: "boolean", probability: 0.9 },
        alreadyAnswered: { type: "boolean", probability: 0.1 },
        liveOpening: { type: "boolean", probability: 0.9 },
        founderCanAdd: { type: "boolean", probability: 0.8 },
        concreteEvidence: { type: "boolean", probability: 0.8 },
      },
    });

    const summary = await getProblemFindingSummary(DEV_WORKSPACE_ID, {
      now: NOW.getTime(),
    });

    expect(mocks.generateText).toHaveBeenCalled();
    expect(mocks.experimentalDecide).toHaveBeenCalled();
    expect(
      summary.groups.some(
        (group) =>
          group.synthesis?.summary ===
          "Recurring Stripe webhook signature validation failure.",
      ),
    ).toBe(true);
    expect(summary.groups.some((group) => group.coherence?.coherent === true)).toBe(
      true,
    );
  });
});
