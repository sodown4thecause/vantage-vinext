import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resetDecisionCallSink, setDecisionCallSink, type DecisionCallRecord } from "@/lib/ai/decision-calls";
import { splitForThread } from "@/lib/exemplars/store";
import { resetExemplarMemoryStore } from "@/lib/exemplars/store";
import { resetLearningMemoryStore, getLearningEngine, threadKey } from "@/lib/learning/engine";
import {
  preScreenEvalRun,
  preScreenPair,
  type PairwiseComparator,
} from "@/lib/learning/pairwise";
import type { EvalArm } from "@/lib/learning/types";

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const COMMUNITY = "pairwise-test";

function threadIdsOn(split: "train" | "holdout", count: number): string[] {
  const found: string[] = [];
  for (let i = 0; found.length < count && i < 500; i += 1) {
    const id = `pair-${i}`;
    if (splitForThread(COMMUNITY, id) === split) found.push(id);
  }
  expect(found.length).toBe(count);
  return found;
}

async function saveExemplar(threadId: string, why = "why") {
  const { memoryExemplarStore } = await import("@/lib/exemplars/store");
  return memoryExemplarStore.save(WORKSPACE, {
    source: {
      community: COMMUNITY,
      threadId,
      permalink: `https://example.test/${threadId}`,
      postedAt: "2026-05-14T09:30:00.000Z",
    },
    excerpt: "excerpt",
    judgment: "preferred",
    why,
    tags: ["learning"],
    consent: { consentToStore: true, useForLearning: true },
    policyVersion: "reply-policy@3",
  });
}

async function setupRun(comparator?: PairwiseComparator) {
  const engine = getLearningEngine();
  const [trainThread] = threadIdsOn("train", 1);
  const holdoutThreads = threadIdsOn("holdout", 2);
  const train = await saveExemplar(trainThread!);
  for (const threadId of holdoutThreads) await saveExemplar(threadId);
  const proposal = await engine.propose(WORKSPACE, {
    community: COMMUNITY,
    kind: "fix",
    diff: "cite the rollback section",
    exemplarIds: [train.id],
  });
  const run = await engine.startEval(WORKSPACE, {
    proposalId: proposal.id,
    seed: 7,
    ...(comparator ? { comparator } : {}),
  });
  return { engine, proposal, run, holdoutThreads };
}

function positionBiasComparator(choice: "first" | "second" = "first"): PairwiseComparator {
  return async () => ({ choice, confidence: 0.9 });
}

function armWinsComparator(winner: EvalArm): PairwiseComparator {
  return async (input) => ({
    choice: input.firstArm === winner ? "first" : "second",
    confidence: 0.9,
  });
}

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  delete process.env.NEON_AI_GATEWAY_BASE_URL;
  delete process.env.NEON_AI_GATEWAY_TOKEN;
  resetExemplarMemoryStore();
  resetLearningMemoryStore();
  resetDecisionCallSink();
});

afterEach(() => {
  resetDecisionCallSink();
  delete process.env.VANTAGE_BACKEND;
});

describe("pairwise pre-screen (#198)", () => {
  it("marks a pair stable only when both swapped orders agree with confidence >= 0.7", async () => {
    const base = {
      threadKey: "k",
      community: COMMUNITY,
      threadId: "t1",
      firstArm: "baseline" as EvalArm,
      secondArm: "proposed_skill" as EvalArm,
      firstText: "baseline",
      secondText: "proposed",
    };
    const calls: Array<[EvalArm, EvalArm]> = [];
    const stable = await preScreenPair({
      ...base,
      comparator: async (input) => {
        calls.push([input.firstArm, input.secondArm]);
        return { choice: input.firstArm === "proposed_skill" ? "first" : "second", confidence: 0.7 };
      },
    });
    expect(calls).toEqual([
      ["baseline", "proposed_skill"],
      ["proposed_skill", "baseline"],
    ]);
    expect(stable).toMatchObject({ agreed: true, stable: true, winner: "proposed_skill" });

    const lowConfidence = await preScreenPair({
      ...base,
      comparator: async (input) => ({
        choice: input.firstArm === "proposed_skill" ? "first" : "second",
        confidence: 0.69,
      }),
    });
    expect(lowConfidence).toMatchObject({ agreed: true, stable: false });

    const disagreeing = await preScreenPair({
      ...base,
      comparator: async () => ({ choice: "first", confidence: 0.9 }),
    });
    expect(disagreeing).toMatchObject({ agreed: false, stable: false, winner: "disagree" });
  });

  it("pre-screens each arm pair against baseline and puts unstable threads first", async () => {
    const threads = [
      { community: COMMUNITY, threadId: "t1", permalink: "https://example.test/t1" },
      { community: COMMUNITY, threadId: "t2", permalink: "https://example.test/t2" },
    ];
    const candidates = Object.fromEntries(
      threads.map((thread) => [
        threadKey(thread.community, thread.threadId),
        (["baseline", "exemplar_retrieval", "proposed_skill"] as EvalArm[]).map((arm) => ({
          arm,
          text: `${thread.threadId}-${arm}`,
          costUsd: 0,
          latencyMs: 0,
        })),
      ]),
    );
    const seenPairs: string[] = [];
    const comparator: PairwiseComparator = async (input) => {
      if (input.threadId === "t1") return { choice: "first", confidence: 0.9 }; // position bias -> unstable
      seenPairs.push(`${input.firstArm}|${input.secondArm}`);
      return {
        choice: input.firstArm === "baseline" ? "first" : "second",
        confidence: 0.95,
      };
    };
    const preScreen = await preScreenEvalRun({
      seed: 7,
      threads,
      candidates,
      comparator,
    });
    const k1 = threadKey(COMMUNITY, "t1");
    const k2 = threadKey(COMMUNITY, "t2");
    expect(preScreen.reviewOrder).toEqual([k1, k2]);
    expect(preScreen.threads[k1]).toMatchObject({ stable: false, needsHumanFirst: true });
    expect(preScreen.threads[k2]).toMatchObject({ stable: true, needsHumanFirst: false });
    expect(
      preScreen.threads[k2]!.pairs.map((pair) => [...pair.arms].sort().join("|")),
    ).toEqual(
      [
        ["baseline", "exemplar_retrieval"],
        ["baseline", "proposed_skill"],
      ].map((arms) => arms.sort().join("|")),
    );
    expect(seenPairs).toHaveLength(4);
  });

  it("returns the pre-screen on the eval run, orders mixed stable/unstable threads and sanitizes the route", async () => {
    const holdout = threadIdsOn("holdout", 2);
    const unstable = holdout[0]!;
    const mixed: PairwiseComparator = async (input) =>
      input.threadId === unstable
        ? { choice: "first", confidence: 0.9 }
        : { choice: input.firstArm === "baseline" ? "first" : "second", confidence: 0.95 };
    const { engine, run } = await setupRun(mixed);
    const unstableKey = threadKey(COMMUNITY, unstable);
    const stableKey = threadKey(COMMUNITY, holdout[1]!);
    expect(run.preScreen).toBeDefined();
    expect(run.preScreen!.threads[unstableKey]).toMatchObject({ stable: false, needsHumanFirst: true });
    expect(run.preScreen!.threads[stableKey]).toMatchObject({ stable: true, needsHumanFirst: false });
    expect(run.preScreen!.reviewOrder).toEqual([unstableKey, stableKey]);
    expect((await engine.getEval(WORKSPACE, run.id))?.preScreen?.reviewOrder).toEqual(
      run.preScreen!.reviewOrder,
    );
    const { GET } = await import(
      "@/app/api/workspace/learning/evals/[id]/prescreen/route"
    );
    const res = await GET(
      new Request(`https://vantage.test/x?workspaceId=${WORKSPACE}`),
      { params: Promise.resolve({ id: run.id }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      preScreen: { reviewOrder: string[] };
    };
    expect(body.preScreen.reviewOrder).toEqual([unstableKey, stableKey]);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("baseline");
    expect(serialized).not.toContain("proposed_skill");
    expect(serialized).not.toContain("winner");
    expect(serialized).not.toContain("cite the rollback section");
  });

  it("never lets the model verdict satisfy the promotion gate without human approval and blind lift", async () => {
    const { engine, proposal, run } = await setupRun(armWinsComparator("proposed_skill"));
    expect(run.preScreen).toBeDefined();
    await engine.decide(WORKSPACE, proposal.id, "approve", "liam");
    for (const thread of run.threads) {
      const key = threadKey(thread.community, thread.threadId);
      const order = run.orders[key]!;
      const baselineLabel = (["A", "B", "C"] as const)[order.indexOf("baseline")]!;
      await engine.score(WORKSPACE, run.id, {
        community: thread.community,
        threadId: thread.threadId,
        preferred: baselineLabel,
        actor: "human",
      });
    }
    const summary = await engine.summary(WORKSPACE, run.id);
    expect(summary.liftPp.proposed_skill).toBeLessThan(0);
    expect(summary.gate.ok).toBe(false);
    expect(summary.gate.reasons).toContain("lift_below_target");
    await expect(engine.promote(WORKSPACE, proposal.id, "liam")).rejects.toMatchObject({
      code: "gate_failed",
    });
  });

  it("logs model-vs-human agreement on decision_calls (stage pairwise)", async () => {
    const records: DecisionCallRecord[] = [];
    setDecisionCallSink((record) => {
      records.push(record);
    });
    const { engine, run, holdoutThreads } = await setupRun(
      armWinsComparator("proposed_skill"),
    );
    const thread = run.threads.find((t) => t.threadId === holdoutThreads[0])!;
    const key = threadKey(thread.community, thread.threadId);
    const order = run.orders[key]!;
    // Human picks baseline: disagrees with the model's proposed_skill winner.
    const baselineLabel = (["A", "B", "C"] as const)[order.indexOf("baseline")]!;
    await engine.score(WORKSPACE, run.id, {
      community: thread.community,
      threadId: thread.threadId,
      preferred: baselineLabel,
      actor: "human",
    });
    const agreement = records.filter((record) => record.stage === "pairwise");
    expect(agreement.length).toBeGreaterThan(0);
    expect(agreement.every((record) => record.modelId === "human-vs-model")).toBe(true);
    expect(agreement.some((record) => record.verdict === "disagree")).toBe(true);
    expect(JSON.stringify(agreement)).not.toContain("cite the rollback section");
  });

  it("ships the pinned learning_pairwise migration", () => {
    const migration = readFileSync("drizzle/pending/0016_learning_pairwise.sql", "utf8");
    expect(migration).toContain("PINNED UNAPPLIED");
    expect(migration).toContain('CREATE TABLE "learning_pairwise"');
    for (const column of ["workspace_id", "run_id", "community", "thread_id", "threshold", "result"]) {
      expect(migration).toContain(`"${column}"`);
    }
    expect(migration).toContain('FOREIGN KEY ("workspace_id","run_id")');
  });
});
