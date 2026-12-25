import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decideChoice,
  decideQuestions,
  type DecisionAnswer,
} from "@/lib/ai/decision";
import {
  hashDecisionState,
  labelForDecisionAction,
  probabilitiesFromAnswers,
  setDecisionCallSink,
  resetDecisionCallSink,
  type DecisionCallRecord,
} from "@/lib/ai/decision-calls";
import { createDecisionJudge } from "@/lib/gate/decision-judge";

const mocks = vi.hoisted(() => ({
  experimentalDecide: vi.fn(),
  decisionModel: vi.fn((id: string) => ({ id })),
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
  mocks.experimentalDecide.mockReset();
  mocks.decisionModel.mockClear();
  resetDecisionCallSink();
});

const answers = (): Record<string, DecisionAnswer> => ({
  alreadyAnswered: { type: "boolean", probability: 0.1 },
  liveOpening: { type: "boolean", probability: 0.9 },
  founderCanAdd: { type: "boolean", probability: 0.8 },
  concreteEvidence: { type: "boolean", probability: 0.7 },
});

describe("decision call log (#195)", () => {
  it("hashes state deterministically without exposing raw text", async () => {
    const a = await hashDecisionState({ b: 2, a: { y: 1, x: "secret thread body" } });
    const b = await hashDecisionState({ a: { x: "secret thread body", y: 1 }, b: 2 });
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(a).not.toContain("secret");
    const other = await hashDecisionState({ a: { x: "different", y: 1 }, b: 2 });
    expect(other).not.toBe(a);
  });

  it("extracts per-question probabilities for boolean, score and choice answers", () => {
    expect(
      probabilitiesFromAnswers({
        gate: { type: "boolean", probability: 0.4 },
        fit: { type: "score", score: 0.8, probabilities: { low: 0.2, high: 0.8 } },
        pick: { type: "choice", choice: "a", probabilities: { a: 0.7, b: 0.3 } },
      }),
    ).toEqual({
      gate: 0.4,
      fit: { low: 0.2, high: 0.8 },
      pick: { a: 0.7, b: 0.3 },
    });
  });

  it("labels use/edit positive and skip negative", () => {
    expect(labelForDecisionAction("use")).toBe("positive");
    expect(labelForDecisionAction("edit")).toBe("positive");
    expect(labelForDecisionAction("skip")).toBe("negative");
    expect(labelForDecisionAction("not_for_me")).toBeNull();
    expect(labelForDecisionAction(null)).toBeNull();
  });

  it("writes one row through the sink for decideQuestions with hash and metadata", async () => {
    mocks.experimentalDecide.mockResolvedValueOnce({
      answers: answers(),
      usage: { inputTokens: 42, outputTokens: 3, totalTokens: 45 },
      providerMetadata: { neon: { confidence: { liveOpening: 0.91 } } },
      response: { modelId: "typesafeai-jev-1-14-0" },
    });
    const records: DecisionCallRecord[] = [];
    const result = await decideQuestions({
      state: { title: "RAW_THREAD_TITLE" },
      questions: { alreadyAnswered: { type: "boolean", instructions: "x", criteria: {} } },
      call: {
        workspaceId: "00000000-0000-4000-8000-000000000001",
        threadKey: "t3_abc",
        stage: "gate",
        threshold: 0.6,
        verdict: (a) => (a.liveOpening as { probability: number }).probability > 0.5 ? "surface" : "skip",
        sink: (record) => { records.push(record); },
      },
    });
    expect(result.usage?.inputTokens).toBe(42);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      workspaceId: "00000000-0000-4000-8000-000000000001",
      threadKey: "t3_abc",
      stage: "gate",
      modelId: "typesafeai-jev-1-14-0",
      threshold: 0.6,
      verdict: "surface",
      inputTokens: 42,
      confidence: { liveOpening: 0.91 },
      probabilities: { alreadyAnswered: 0.1, liveOpening: 0.9, founderCanAdd: 0.8, concreteEvidence: 0.7 },
    });
    expect(records[0]!.stateSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(records[0])).not.toContain("RAW_THREAD_TITLE");
  });

  it("logs decideChoice as a pairwise call with its chosen verdict", async () => {
    mocks.experimentalDecide.mockResolvedValueOnce({
      answers: { answer: { type: "choice", choice: "second", probabilities: { first: 0.2, second: 0.8 } } },
      usage: { inputTokens: 17 },
      providerMetadata: { neon: { confidence: { answer: 0.8 } } },
    });
    const records: DecisionCallRecord[] = [];
    const choice = await decideChoice({
      state: { left: "A", right: "B" },
      question: { instructions: "Pick", criteria: { first: "L", second: "R" } },
      call: { workspaceId: null, threadKey: "pair-1", stage: "pairwise", sink: (r) => { records.push(r); } },
    });
    expect(choice).toBe("second");
    expect(records[0]).toMatchObject({
      stage: "pairwise",
      threadKey: "pair-1",
      verdict: "second",
      probabilities: { answer: { first: 0.2, second: 0.8 } },
      inputTokens: 17,
    });
  });

  it("createDecisionJudge passes workspace, gate stage, thread key and threshold to the sink", async () => {
    const records: DecisionCallRecord[] = [];
    setDecisionCallSink((record) => { records.push(record); });
    // Use the real decideQuestions path so createDecisionJudge's call metadata is exercised.
    mocks.experimentalDecide.mockResolvedValueOnce({
      answers: answers(),
      usage: { inputTokens: 9 },
      providerMetadata: { neon: { confidence: { alreadyAnswered: 0.88 } } },
    });
    const judge = createDecisionJudge({ threshold: 0.5, workspaceId: "00000000-0000-4000-8000-000000000001" });
    await judge({
      platform: "reddit",
      community: "r/SaaS",
      threadId: "t3_thread",
      title: "Title",
      body: "Body",
      author: "op",
      flair: null,
      opReplies: [],
      ageHours: 2,
    });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      workspaceId: "00000000-0000-4000-8000-000000000001",
      threadKey: "t3_thread",
      stage: "gate",
      threshold: 0.5,
      verdict: "surface",
      inputTokens: 9,
    });
  });

  it("ships the pinned decision_calls table and decision_labels join", () => {
    const sql = readFileSync("drizzle/pending/0014_decision_calls.sql", "utf8");
    expect(sql).toContain("PINNED UNAPPLIED");
    expect(sql).toContain('CREATE TABLE "decision_calls"');
    for (const column of [
      "workspace_id", "thread_key", "run_id", "stage", "model_id", "state_sha256",
      "probabilities", "confidence", "threshold", "thresholds", "verdict",
      "latency_ms", "input_tokens", "created_at",
    ]) {
      expect(sql).toContain(`"${column}"`);
    }
    expect(sql).toContain('CREATE VIEW "decision_labels"');
    expect(sql).toMatch(/JOIN "threads" t[\s\S]*thread_key/);
    expect(sql).toMatch(/JOIN "thread_decisions" td[\s\S]*thread_id/);
    expect(sql).toContain("IN ('use', 'edit') THEN true");
    expect(sql).toContain("= 'skip' THEN false");
    expect(sql).toContain('"skip_reason"');
  });
});
