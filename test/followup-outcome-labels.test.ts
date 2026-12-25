import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecideFn } from "@/lib/ai/decision";
import {
  resetDecisionCallSink,
  type DecisionCallRecord,
} from "@/lib/ai/decision-calls";
import { outcomeAgreementReport } from "@/lib/followup/outcome-agreement";
import {
  buildOutcomeState,
  createOutcomeLabeller,
  OUTCOME_LABELS,
  OUTCOME_REGEX_MODEL_ID,
  outcomeVerdictString,
} from "@/lib/followup/outcome-labeller";
import { runOutcomeShadow } from "@/lib/followup/outcome-shadow";
import { resetFollowUpMemoryStore } from "@/lib/followup/store";
import type { FollowUpReply, FollowUpWatch } from "@/lib/followup/types";
import { regexOutcomeLabels } from "@/lib/followup/watcher";
import { FOLLOWUP_CLASSIFY_CASES } from "./fixtures/followup-cases";

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const THREAD_URL = "https://www.reddit.com/r/SaaS/comments/thread1";
const REPLY_URL = "https://www.reddit.com/r/SaaS/comments/thread1/reply1";
const POSTED_AT = "2026-12-01T00:00:00Z";
const NOW = Date.parse("2026-12-03T12:00:00Z");

function watch(overrides: Partial<FollowUpWatch> = {}): FollowUpWatch {
  return {
    id: crypto.randomUUID(),
    workspaceId: WORKSPACE,
    permalink: REPLY_URL,
    threadPermalink: THREAD_URL,
    postedAt: POSTED_AT,
    expiresAt: "2026-12-08T00:00:00Z",
    status: "active",
    outcomes: {},
    createdAt: POSTED_AT,
    ...overrides,
  };
}

function reply(overrides: Partial<FollowUpReply> = {}): FollowUpReply {
  return {
    id: "r1",
    permalink: "https://www.reddit.com/r/SaaS/comments/thread1/reply2",
    threadPermalink: THREAD_URL,
    body: "That fixed it, thank you!",
    authorIsOp: true,
    authorIsFounder: false,
    createdAt: "2026-12-02T00:00:00Z",
    upvotes: 0,
    ...overrides,
  };
}

function fakeDecide(probabilities: Partial<Record<(typeof OUTCOME_LABELS)[number], number>> = {}) {
  return vi.fn<DecideFn>(async () => ({
    answers: {
      fixConfirmed: { type: "boolean", probability: probabilities.fixConfirmed ?? 0.9 },
      disagreement: { type: "boolean", probability: probabilities.disagreement ?? 0.1 },
      stillBroken: { type: "boolean", probability: probabilities.stillBroken ?? 0.1 },
    },
    usage: { inputTokens: 11 },
    providerMetadata: { neon: { confidence: { fixConfirmed: 0.8 } } },
  }));
}

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  resetFollowUpMemoryStore();
  resetDecisionCallSink();
  delete process.env.NEON_AI_GATEWAY_BASE_URL;
  delete process.env.NEON_AI_GATEWAY_TOKEN;
});

afterEach(() => {
  resetDecisionCallSink();
  delete process.env.VANTAGE_BACKEND;
});

describe("outcome labels beside the regex watcher (#199)", () => {
  it("derives regex labels from the existing classification fixtures", () => {
    for (const testCase of FOLLOWUP_CLASSIFY_CASES) {
      const labels = regexOutcomeLabels(reply({ body: testCase.body, authorIsOp: testCase.op }));
      if (testCase.expected === "op_confirmed_fix") {
        expect(labels).toEqual({ fixConfirmed: true, disagreement: false, stillBroken: false });
      } else if (testCase.expected === "technical_correction") {
        expect(labels.fixConfirmed).toBe(false);
        expect(labels.disagreement || labels.stillBroken).toBe(true);
      } else {
        expect(labels).toEqual({ fixConfirmed: false, disagreement: false, stillBroken: false });
      }
    }
  });

  it("never signals from quoted text or code", () => {
    for (const body of [
      "> That fixed it, thank you!\n\nStill reading.",
      "```\nit doesn't work\n```",
      "```\nit doesn't work", // unterminated fence
      "Use `it doesn't work` as the error text.",
      "> I disagree, the limit is 100.",
    ]) {
      expect(regexOutcomeLabels(reply({ body }))).toEqual({
        fixConfirmed: false,
        disagreement: false,
        stillBroken: false,
      });
    }
    expect(buildOutcomeState(reply({ body: "> quoted\n`code`\nThat fixed it" })).reply.trim())
      .toBe("that fixed it");
  });

  it("asks three boolean questions, strips quotes/code and logs a stage=outcome call", async () => {
    const decide = fakeDecide({ fixConfirmed: 0.9, disagreement: 0.2, stillBroken: 0.1 });
    const records: DecisionCallRecord[] = [];
    const labeller = createOutcomeLabeller({
      workspaceId: WORKSPACE,
      decide,
      sink: (record) => { records.push(record); },
    });
    const result = await labeller(
      reply({ body: "> quoted claim\n\n```js\nit broke\n```\nThanks, that fixed it!" }),
      { threadKey: THREAD_URL, watchId: "w1" },
    );
    expect(result.labels).toEqual({ fixConfirmed: true, disagreement: false, stillBroken: false });
    expect(decide).toHaveBeenCalledTimes(1);
    const call = decide.mock.calls[0]![0];
    expect(Object.keys(call.questions).sort()).toEqual([...OUTCOME_LABELS].sort());
    for (const question of Object.values(call.questions)) expect(question.type).toBe("boolean");
    const state = JSON.stringify(call.state);
    expect(state).not.toContain("quoted claim");
    expect(state).not.toContain("it broke");
    expect(state).toContain("thanks, that fixed it");
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      workspaceId: WORKSPACE,
      threadKey: THREAD_URL,
      stage: "outcome",
      threshold: 0.5,
      inputTokens: 11,
      confidence: { fixConfirmed: 0.8 },
      probabilities: { fixConfirmed: 0.9, disagreement: 0.2, stillBroken: 0.1 },
    });
    expect(records[0]!.stateSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("runs both labellers on in-scope replies and keeps scope rules", async () => {
    const records: DecisionCallRecord[] = [];
    const decide = fakeDecide({ fixConfirmed: 0.9 });
    const labeller = createOutcomeLabeller({
      workspaceId: WORKSPACE,
      decide,
      sink: (record) => { records.push(record); },
    });
    const result = await runOutcomeShadow({
      workspaceId: WORKSPACE,
      watch: watch(),
      replies: [
        reply({ id: "a", body: "That fixed it!" }),
        reply({ id: "b", body: "That fixed it!", authorIsFounder: true }),
        reply({ id: "c", body: "That fixed it!", threadPermalink: "https://www.reddit.com/other" }),
        reply({ id: "d", body: "That fixed it!", createdAt: "2026-11-30T00:00:00Z" }),
      ],
      now: NOW,
      labeller,
      sink: (record) => { records.push(record); },
    });
    expect(result).toEqual({ evaluated: 1, regexLogged: 1, modelLogged: 1 });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(records).toHaveLength(2);
    expect(records.map((record) => record.stage)).toEqual(["outcome", "outcome"]);
    expect(records.map((record) => record.modelId).sort()).toEqual(
      [OUTCOME_REGEX_MODEL_ID, "typesafeai-jev-1-14-0"].sort(),
    );
    // Same state hash pairs the regex and model rows for agreement reporting.
    expect(records[0]!.stateSha256).toBe(records[1]!.stateSha256);
    expect(JSON.stringify(records)).not.toContain("That fixed it");
  });

  it("never changes a check when the model labeller fails", async () => {
    const { registerFollowUpWatch, checkFollowUpWatchAsync } = await import("@/lib/followup/store");
    const { watch: registered } = registerFollowUpWatch(WORKSPACE, {
      permalink: REPLY_URL,
      threadPermalink: THREAD_URL,
      postedAt: POSTED_AT,
    });
    const records: DecisionCallRecord[] = [];
    const result = await checkFollowUpWatchAsync(
      WORKSPACE,
      registered.id,
      [reply({ body: "That fixed it, thank you!" })],
      NOW,
      {
        labeller: async () => { throw new Error("model down"); },
        decisionSink: (record) => { records.push(record); },
      },
    );
    expect(result.check.outcomes.map((outcome) => outcome.signal)).toContain("op_confirmed_fix");
    expect(records.some((record) => record.modelId === OUTCOME_REGEX_MODEL_ID)).toBe(true);
  });

  it("reports agreement per label between regex and model rows", () => {
    const regex = (threadKey: string, hash: string, labels: [boolean, boolean, boolean]) => ({
      threadKey,
      stateSha256: hash,
      modelId: OUTCOME_REGEX_MODEL_ID,
      probabilities: {
        fixConfirmed: labels[0] ? 1 : 0,
        disagreement: labels[1] ? 1 : 0,
        stillBroken: labels[2] ? 1 : 0,
      },
      calledAt: "2027-01-01T00:00:00Z",
    });
    const model = (threadKey: string, hash: string, p: [number, number, number]) => ({
      threadKey,
      stateSha256: hash,
      modelId: "typesafeai-jev-1-14-0",
      probabilities: {
        fixConfirmed: p[0],
        disagreement: p[1],
        stillBroken: p[2],
      },
      calledAt: "2027-01-01T00:00:01Z",
    });
    const report = outcomeAgreementReport([
      regex("t", "h1", [true, false, false]),
      model("t", "h1", [0.9, 0.1, 0.1]),
      regex("t", "h2", [false, false, false]),
      model("t", "h2", [0.8, 0.8, 0.1]),
      regex("t", "h3", [false, true, false]),
      model("t", "h3", [0.2, 0.7, 0.2]),
    ]);
    expect(report.paired).toBe(3);
    const summary = report.models["typesafeai-jev-1-14-0"]!;
    expect(summary.labels.fixConfirmed).toMatchObject({
      n: 3, agreed: 2, regexTrue: 1, modelTrue: 2, modelOnly: 1, regexOnly: 0,
    });
    expect(summary.labels.disagreement).toMatchObject({
      n: 3, agreed: 2, regexTrue: 1, modelTrue: 2, modelOnly: 1, regexOnly: 0,
    });
    expect(summary.labels.stillBroken).toMatchObject({ n: 3, agreed: 3 });
    expect(summary.labels.fixConfirmed.rate).toBeCloseTo(2 / 3);
    expect(summary.overall).toMatchObject({ comparisons: 9, agreed: 7 });
    expect(JSON.stringify(report)).not.toContain("h1");
  });
});
