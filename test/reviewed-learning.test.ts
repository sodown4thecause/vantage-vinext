import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

/**
 * Issue #90: reviewed learning improves the next recommendation.
 *
 * Policy pins from the issue and docs/product-frame.md:
 * - learning retrieval is gated on #89 useForLearning + workspace scope +
 *   train split only; holdout is NEVER a learning input;
 * - skill diffs are narrow, explicit, versioned proposals (fix|specialize|
 *   capture) with exact exemplar IDs, parent lineage and workspace/community
 *   scope — no silent rewriting, no model-weight training, zero provider calls;
 * - blind 3-arm holdout comparison (baseline | exemplar_retrieval |
 *   proposed_skill) on the SAME frozen threads, seeded candidate-order
 *   randomization, engagement masked, human blinded scores with explicit
 *   denominators, cost/latency reported;
 * - hard promotion gate: explicit human approval + zero critical citation/
 *   policy regressions + configurable preference-lift target (default +10pp);
 * - idempotent promotion, instant version rollback, deletion/masking replay;
 * - metrics/summaries/telemetry are aggregates and ids only, never raw text.
 *
 * Route conventions follow test/exemplar-feedback.test.ts: memory backend,
 * 400 invalid_request, authorization status + {error:"forbidden"},
 * 404 not_found, 409 conflict / gate_failed.
 */

const captureSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/posthog", () => ({
  requestAnalytics: async () => ({
    analytics: { capture: captureSpy, isFeatureEnabled: async () => false },
  }),
}));

const DIFF_SENTINEL = "SKILLDIFF-SENTINEL-8a2c";
const TRAIN_WHY_SENTINEL = "TRAINWHY-SENTINEL-5e9d";
const HOLDOUT_WHY_SENTINEL = "HOLDOUTWHY-SENTINEL-3b7f";
const EXCERPT_SENTINEL = "EXCERPT-SENTINEL-9f3a";
const RATIONALE_SENTINEL = "RATIONALE-SENTINEL-6c4e";
const ALL_TEXT_SENTINELS = [
  DIFF_SENTINEL,
  TRAIN_WHY_SENTINEL,
  HOLDOUT_WHY_SENTINEL,
  EXCERPT_SENTINEL,
  RATIONALE_SENTINEL,
];

// #114 made SaveExemplarInput a discriminated union; every learning fixture
// saves a preferred exemplar, so pin the helper to that branch.
type ExemplarInput = Extract<
  Parameters<(typeof import("@/lib/exemplars/store"))["memoryExemplarStore"]["save"]>[1],
  { judgment: "preferred" }
>;

function exemplarInput(
  community: string,
  threadId: string,
  overrides: Partial<ExemplarInput> = {},
): ExemplarInput {
  return {
    source: {
      community,
      threadId,
      permalink: `https://news.ycombinator.com/item?id=${threadId}`,
      postedAt: "2026-05-14T09:30:00.000Z",
    },
    excerpt: EXCERPT_SENTINEL,
    judgment: "preferred",
    why: TRAIN_WHY_SENTINEL,
    tags: ["learning"],
    consent: { consentToStore: true, useForLearning: true },
    policyVersion: "reply-policy@3",
    ...overrides,
  };
}

/** Deterministic thread ids on a chosen split side (split is pure per thread). */
async function threadIdsOn(
  split: "train" | "holdout",
  count: number,
  community = "hacker-news",
): Promise<string[]> {
  const { splitForThread } = await import("@/lib/exemplars/store");
  const found: string[] = [];
  for (let i = 0; found.length < count && i < 500; i += 1) {
    const threadId = `item-90${i}`;
    if (splitForThread(community, threadId) === split) found.push(threadId);
  }
  expect(found.length).toBe(count);
  return found;
}

async function saveExemplar(
  workspaceId: string,
  community: string,
  threadId: string,
  overrides: Partial<ExemplarInput> = {},
) {
  const { memoryExemplarStore } = await import("@/lib/exemplars/store");
  return memoryExemplarStore.save(workspaceId, exemplarInput(community, threadId, overrides));
}

async function loadEngine() {
  return await import("@/lib/learning/engine");
}

/** A workspace with one eligible train exemplar; returns engine + exemplar. */
async function setupTrain(workspaceId = DEV_WORKSPACE_ID) {
  const engine = (await loadEngine()).getLearningEngine();
  const [trainThread] = await threadIdsOn("train", 1);
  const train = await saveExemplar(workspaceId, "hacker-news", trainThread);
  return { engine, train, trainThread };
}

/** Propose → approve → eval → score every thread for the proposed arm. */
async function happyPath(seed = 7, liftTargetPp?: number) {
  const { engine, train } = await setupTrain();
  const holdoutThreads = await threadIdsOn("holdout", 2);
  for (const threadId of holdoutThreads) {
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", threadId, {
      why: HOLDOUT_WHY_SENTINEL,
    });
  }
  const proposal = await engine.propose(DEV_WORKSPACE_ID, {
    community: "hacker-news",
    kind: "fix",
    diff: DIFF_SENTINEL,
    exemplarIds: [train.id],
    rationale: RATIONALE_SENTINEL,
  });
  await engine.decide(DEV_WORKSPACE_ID, proposal.id, "approve", "human-reviewer");
  const run = await engine.startEval(DEV_WORKSPACE_ID, {
    proposalId: proposal.id,
    seed,
    ...(liftTargetPp !== undefined ? { liftTargetPp } : {}),
  });
  const { threadKey } = await loadEngine();
  for (const thread of run.threads) {
    const order = run.orders[threadKey(thread.community, thread.threadId)]!;
    const label = (["A", "B", "C"] as const)[order.indexOf("proposed_skill")];
    await engine.score(DEV_WORKSPACE_ID, run.id, {
      community: thread.community,
      threadId: thread.threadId,
      preferred: label,
      actor: "human-reviewer",
    });
  }
  return { engine, train, proposal, run };
}

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  captureSpy.mockClear();
  vi.resetModules();
  const { resetExemplarMemoryStore } = await import("@/lib/exemplars/store");
  resetExemplarMemoryStore();
  const { resetLearningMemoryStore } = await import("@/lib/learning/engine");
  resetLearningMemoryStore();
});

describe("learning retrieval gate (#89 opt-in + workspace + train split)", () => {
  it("returns only eligible train-split exemplars of the caller's workspace", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    const holdout = await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread, {
      why: HOLDOUT_WHY_SENTINEL,
    });
    const optOutThread = (await threadIdsOn("train", 2))[1]!;
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", optOutThread, {
      consent: { consentToStore: true, useForLearning: false },
    });
    const foreign = await saveExemplar(OTHER_WORKSPACE_ID, "hacker-news", train.source.threadId);

    const retrieved = await engine.retrieveLearningExemplars(DEV_WORKSPACE_ID);
    expect(retrieved.map((e) => e.id)).toEqual([train.id]);
    // Holdout never reaches learning, even when fully opted in.
    expect(retrieved.map((e) => e.id)).not.toContain(holdout.id);
    // Each workspace sees only its own eligible exemplars.
    expect((await engine.retrieveLearningExemplars(OTHER_WORKSPACE_ID)).map((e) => e.id)).toEqual([
      foreign.id,
    ]);
  });

  it("re-applies the gate on every call: exclude, restore and delete replay", async () => {
    const { engine, train } = await setupTrain();
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    await memoryExemplarStore.exclude(DEV_WORKSPACE_ID, train.id);
    expect(await engine.retrieveLearningExemplars(DEV_WORKSPACE_ID)).toEqual([]);
    await memoryExemplarStore.restore(DEV_WORKSPACE_ID, train.id);
    expect((await engine.retrieveLearningExemplars(DEV_WORKSPACE_ID)).map((e) => e.id)).toEqual([
      train.id,
    ]);
    await memoryExemplarStore.delete(DEV_WORKSPACE_ID, train.id);
    expect(await engine.retrieveLearningExemplars(DEV_WORKSPACE_ID)).toEqual([]);
    // Replay after deletion never resurrects the exemplar.
    expect(await engine.retrieveLearningExemplars(DEV_WORKSPACE_ID)).toEqual([]);
  });
});

describe("seeded blind candidate order", () => {
  it("is a deterministic permutation of the three arms per seed+thread", async () => {
    const { seededArmOrder } = await loadEngine();
    const order = seededArmOrder(42, "hacker-news", "item-1");
    expect(seededArmOrder(42, "hacker-news", "item-1")).toEqual(order);
    expect([...order].sort()).toEqual(["baseline", "exemplar_retrieval", "proposed_skill"]);
  });

  it("actually randomizes: orders vary across threads and seeds", async () => {
    const { seededArmOrder } = await loadEngine();
    const orders = Array.from({ length: 24 }, (_, i) =>
      seededArmOrder(7, "hacker-news", `item-${i}`).join(","),
    );
    expect(new Set(orders).size).toBeGreaterThan(1);
    const seedsDiffer = Array.from({ length: 24 }, (_, i) => {
      const a = seededArmOrder(7, "hacker-news", `item-${i}`).join(",");
      const b = seededArmOrder(8, "hacker-news", `item-${i}`).join(",");
      return a !== b;
    });
    expect(seedsDiffer.some(Boolean)).toBe(true);
  });
});

describe("JSONB-safe thread keys", () => {
  const NUL = String.fromCharCode(0);
  // The exact escape sequence PostgreSQL's JSONB parser refuses, derived from
  // the JSON serializer itself rather than hand-written.
  const NUL_ESCAPE = JSON.stringify(NUL).slice(1, -1);

  it("threadKey never embeds NUL and round-trips as JSON", async () => {
    const { threadKey } = await loadEngine();
    const key = threadKey("hacker-news", "item-1");
    expect(key).not.toContain(NUL);
    expect(JSON.parse(key)).toEqual(["hacker-news", "item-1"]);
  });

  it("distinct community/thread pairs never collide, even with separators", async () => {
    const { threadKey } = await loadEngine();
    expect(threadKey(`a${NUL}b`, "c")).not.toBe(threadKey("a", `b${NUL}c`));
    expect(threadKey("a:b", "c")).not.toBe(threadKey("a", "b:c"));
    expect(threadKey('a"b', "c")).not.toBe(threadKey("a", 'b"c'));
    expect(threadKey("a\\b", "c")).not.toBe(threadKey("a", "b\\c"));
  });

  it("eval run candidate/order keys are JSONB-safe end to end", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread!);
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    for (const key of [...Object.keys(run.candidates), ...Object.keys(run.orders)]) {
      expect(key).not.toContain(NUL);
    }
    // What a JSONB insert would actually receive: no escaped NUL anywhere.
    const serialized = JSON.stringify({ candidates: run.candidates, orders: run.orders });
    expect(serialized).not.toContain(NUL_ESCAPE);
  });
});

describe("narrow skill-diff proposals with lineage and scope", () => {
  it("records kind, exact exemplar IDs, version 1, null parent and scope", async () => {
    const { engine, train } = await setupTrain();
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "specialize",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
      rationale: RATIONALE_SENTINEL,
    });
    expect(proposal.workspaceId).toBe(DEV_WORKSPACE_ID);
    expect(proposal.community).toBe("hacker-news");
    expect(proposal.kind).toBe("specialize");
    expect(proposal.diff).toBe(DIFF_SENTINEL);
    expect(proposal.exemplarIds).toEqual([train.id]);
    expect(proposal.version).toBe(1);
    expect(proposal.parentVersionId).toBeNull();
    expect(proposal.status).toBe("proposed");
    expect(Number.isNaN(Date.parse(proposal.createdAt))).toBe(false);
    expect((await engine.listProposals(DEV_WORKSPACE_ID)).map((p) => p.id)).toEqual([
      proposal.id,
    ]);
    expect(await engine.listProposals(OTHER_WORKSPACE_ID)).toEqual([]);
  });

  it("rejects exemplar IDs that are not eligible train learning inputs", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    const holdout = await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread);
    const foreign = await saveExemplar(OTHER_WORKSPACE_ID, "hacker-news", train.source.threadId);
    const { LearningError } = await import("@/lib/learning/types");
    const base = { community: "hacker-news", kind: "fix" as const, diff: DIFF_SENTINEL };
    for (const ids of [[holdout.id], [foreign.id], ["00000000-0000-4000-8000-000000000099"]]) {
      await expect(
        engine.propose(DEV_WORKSPACE_ID, { ...base, exemplarIds: ids }),
      ).rejects.toBeInstanceOf(LearningError);
    }
    await expect(
      engine.propose(DEV_WORKSPACE_ID, { ...base, exemplarIds: [] }),
    ).rejects.toBeInstanceOf(LearningError);
    await expect(
      engine.propose(DEV_WORKSPACE_ID, { ...base, kind: "rewrite" as never, exemplarIds: [train.id] }),
    ).rejects.toBeInstanceOf(LearningError);
    await expect(
      engine.propose(DEV_WORKSPACE_ID, { ...base, diff: "   ", exemplarIds: [train.id] }),
    ).rejects.toBeInstanceOf(LearningError);
  });

  it("rejects an exemplar from another community in the same workspace", async () => {
    const { engine, train } = await setupTrain();
    const [redditTrain] = await threadIdsOn("train", 1, "reddit");
    const reddit = await saveExemplar(DEV_WORKSPACE_ID, "reddit", redditTrain!, {
      source: {
        community: "reddit",
        threadId: redditTrain!,
        permalink: `https://reddit.com/r/dev/comments/${redditTrain}`,
        postedAt: "2026-05-14T09:30:00.000Z",
      },
    });
    // The reddit exemplar IS an eligible train input of this workspace...
    expect(
      (await engine.retrieveLearningExemplars(DEV_WORKSPACE_ID)).map((e) => e.id),
    ).toContain(reddit.id);
    const base = { kind: "fix" as const, diff: DIFF_SENTINEL };
    // ...but it can never justify a hacker-news diff, alone or mixed with own ids.
    for (const ids of [[reddit.id], [train.id, reddit.id]]) {
      await expect(
        engine.propose(DEV_WORKSPACE_ID, { ...base, community: "hacker-news", exemplarIds: ids }),
      ).rejects.toMatchObject({ code: "invalid" });
    }
    // Its own community may still cite it: the gate is community-scoped, not a ban.
    const own = await engine.propose(DEV_WORKSPACE_ID, {
      ...base,
      community: "reddit",
      exemplarIds: [reddit.id],
    });
    expect(own.community).toBe("reddit");
    expect(own.exemplarIds).toEqual([reddit.id]);
    expect(own.version).toBe(1);
  });

  it("chains version lineage inside one workspace+community scope only", async () => {
    const { engine, train } = await setupTrain();
    const v1 = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "capture",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const v2 = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: `${DIFF_SENTINEL}-v2`,
      exemplarIds: [train.id],
      baseVersionId: v1.id,
    });
    expect(v2.version).toBe(2);
    expect(v2.parentVersionId).toBe(v1.id);
    // A foreign or unknown parent is invalid, never silently re-rooted.
    await expect(
      engine.propose(DEV_WORKSPACE_ID, {
        community: "hacker-news",
        kind: "fix",
        diff: DIFF_SENTINEL,
        exemplarIds: [train.id],
        baseVersionId: "00000000-0000-4000-8000-000000000099",
      }),
    ).rejects.toBeInstanceOf((await import("@/lib/learning/types")).LearningError);
    // Another community starts its own lineage at version 1, citing its own
    // exemplars: a hacker-news id can never justify a reddit diff.
    const [redditTrain] = await threadIdsOn("train", 1, "reddit");
    const reddit = await saveExemplar(DEV_WORKSPACE_ID, "reddit", redditTrain!, {
      source: {
        community: "reddit",
        threadId: redditTrain!,
        permalink: `https://reddit.com/r/dev/comments/${redditTrain}`,
        postedAt: "2026-05-14T09:30:00.000Z",
      },
    });
    const other = await engine.propose(DEV_WORKSPACE_ID, {
      community: "reddit",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [reddit.id],
    });
    expect(other.version).toBe(1);
    expect(other.parentVersionId).toBeNull();
  });

  it("decide is an explicit human act, idempotent for the same decision", async () => {
    const { engine, train } = await setupTrain();
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const approved = await engine.decide(DEV_WORKSPACE_ID, proposal.id, "approve", "liam");
    expect(approved.status).toBe("approved");
    expect(approved.actor).toBe("liam");
    expect(approved.decidedAt).toBeTruthy();
    const again = await engine.decide(DEV_WORKSPACE_ID, proposal.id, "approve", "liam");
    expect(again).toEqual(approved);
    await expect(
      engine.decide(DEV_WORKSPACE_ID, proposal.id, "reject", "liam"),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      engine.decide(OTHER_WORKSPACE_ID, proposal.id, "approve", "liam"),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("blind holdout 3-arm harness", () => {
  it("freezes the same holdout threads for all three arms, never train threads", async () => {
    const { engine, train } = await setupTrain();
    const holdoutThreads = await threadIdsOn("holdout", 2);
    for (const threadId of holdoutThreads) {
      await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", threadId, {
        why: HOLDOUT_WHY_SENTINEL,
      });
    }
    // A second exemplar on the same holdout thread must not duplicate it.
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThreads[0]!, {
      source: {
        community: "hacker-news",
        threadId: holdoutThreads[0]!,
        permalink: `https://news.ycombinator.com/item?id=${holdoutThreads[0]}&reply=2`,
        postedAt: "2026-06-01T00:00:00.000Z",
      },
      why: HOLDOUT_WHY_SENTINEL,
    });
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    const { threadKey } = await loadEngine();
    expect(run.threads.map((t) => t.threadId).sort()).toEqual([...holdoutThreads].sort());
    expect(run.threads.map((t) => t.threadId)).not.toContain(train.source.threadId);
    expect(run.liftTargetPp).toBe(10);
    expect(run.status).toBe("open");
    for (const thread of run.threads) {
      const key = threadKey(thread.community, thread.threadId);
      const candidates = run.candidates[key]!;
      expect(candidates.map((c) => c.arm).sort()).toEqual([
        "baseline",
        "exemplar_retrieval",
        "proposed_skill",
      ]);
      expect(run.orders[key]!.length).toBe(3);
      const byArm = Object.fromEntries(candidates.map((c) => [c.arm, c]));
      // Offline runtime: zero provider cost, measured latency, local text.
      for (const candidate of candidates) {
        expect(candidate.costUsd).toBe(0);
        expect(candidate.latencyMs).toBeGreaterThanOrEqual(0);
        expect(candidate.text.length).toBeGreaterThan(0);
        expect(candidate.text).not.toContain(HOLDOUT_WHY_SENTINEL);
      }
      expect(byArm.exemplar_retrieval!.text).toContain(TRAIN_WHY_SENTINEL);
      expect(byArm.proposed_skill!.text).toContain(DIFF_SENTINEL);
      expect(byArm.baseline!.text).not.toContain(TRAIN_WHY_SENTINEL);
      expect(byArm.baseline!.text).not.toContain(DIFF_SENTINEL);
      // Blinded by construction: every arm shares the same neutral preamble;
      // no card may name or hint at its arm.
      expect(byArm.exemplar_retrieval!.text.startsWith(byArm.baseline!.text)).toBe(true);
      expect(byArm.proposed_skill!.text.startsWith(byArm.baseline!.text)).toBe(true);
      for (const candidate of candidates) {
        const lower = candidate.text.toLowerCase();
        expect(lower).not.toContain("baseline");
        expect(lower).not.toContain("exemplar_retrieval");
        expect(lower).not.toContain("proposed_skill");
        expect(lower).not.toContain("guidance from reviewed example");
        expect(lower).not.toContain("skill fix");
        expect(lower).not.toContain("skill specialize");
        expect(lower).not.toContain("skill capture");
      }
    }
  });

  it("masks engagement at freeze: popularity never enters the harness", async () => {
    const { freezeHoldoutThreads } = await loadEngine();
    const holdoutThreads = await threadIdsOn("holdout", 1);
    const view = await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThreads[0]!);
    const polluted = {
      ...view,
      ...({ upvotes: 999999, score: 999999, engagement: { upvotes: 999999 } } as object),
    };
    const frozen = freezeHoldoutThreads([polluted as typeof view]);
    expect(frozen.length).toBe(1);
    const serialized = JSON.stringify(frozen);
    expect(serialized).not.toContain("999999");
    expect(serialized).not.toContain("upvotes");
    expect(serialized).not.toContain(EXCERPT_SENTINEL);
    expect(serialized).not.toContain(TRAIN_WHY_SENTINEL);
    expect(Object.keys(frozen[0]!).sort()).toEqual(["community", "permalink", "threadId"]);
  });

  it("blind cards expose labels and text only — no arm identity, no engagement", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread, {
      why: HOLDOUT_WHY_SENTINEL,
    });
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 11 });
    const blind = await engine.blindCards(DEV_WORKSPACE_ID, run.id, "hacker-news", holdoutThread);
    expect(blind.cards.map((c) => c.label)).toEqual(["A", "B", "C"]);
    const { threadKey } = await loadEngine();
    const order = run.orders[threadKey("hacker-news", holdoutThread)]!;
    const candidates = run.candidates[threadKey("hacker-news", holdoutThread)]!;
    blind.cards.forEach((card, i) => {
      expect(card.text).toBe(candidates.find((c) => c.arm === order[i])!.text);
    });
    const serialized = JSON.stringify(blind).toLowerCase();
    expect(serialized).not.toContain("baseline");
    expect(serialized).not.toContain("exemplar_retrieval");
    expect(serialized).not.toContain("proposed_skill");
    expect(serialized).not.toContain("guidance from reviewed example");
    expect(serialized).not.toContain("skill fix");
    expect(serialized).not.toContain("999999");
    await expect(
      engine.blindCards(DEV_WORKSPACE_ID, run.id, "hacker-news", "item-does-not-exist"),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("replays deterministically with the same seed and reflects deletions", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread, {
      why: HOLDOUT_WHY_SENTINEL,
    });
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const first = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    const replay = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    expect(replay.id).not.toBe(first.id);
    expect(replay.orders).toEqual(first.orders);
    const { threadKey } = await loadEngine();
    const key = threadKey("hacker-news", holdoutThread);
    const textOf = (run: typeof first) =>
      Object.fromEntries(run.candidates[key]!.map((c) => [c.arm, c.text]));
    expect(textOf(replay)).toEqual(textOf(first));

    // Deletion replay: a deleted train exemplar never re-enters new candidates.
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    await memoryExemplarStore.delete(DEV_WORKSPACE_ID, train.id);
    const afterDelete = await engine.startEval(DEV_WORKSPACE_ID, {
      proposalId: proposal.id,
      seed: 7,
    });
    expect(JSON.stringify(afterDelete.candidates)).not.toContain(TRAIN_WHY_SENTINEL);
    expect(afterDelete.orders).toEqual(first.orders);
    await expect(
      engine.propose(DEV_WORKSPACE_ID, {
        community: "hacker-news",
        kind: "fix",
        diff: DIFF_SENTINEL,
        exemplarIds: [train.id],
      }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("invalidates cached blind cards when a referenced train exemplar is deleted", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread!, {
      why: HOLDOUT_WHY_SENTINEL,
    });
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    // The run tracks exactly the train exemplars whose why text it cached.
    expect(run.exemplarIds).toEqual([train.id]);
    const before = await engine.blindCards(
      DEV_WORKSPACE_ID, run.id, "hacker-news", holdoutThread!,
    );
    expect(JSON.stringify(before)).toContain(TRAIN_WHY_SENTINEL);

    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    await memoryExemplarStore.delete(DEV_WORKSPACE_ID, train.id);
    // Deleted guidance must not keep being served from the run's cache.
    await expect(
      engine.blindCards(DEV_WORKSPACE_ID, run.id, "hacker-news", holdoutThread!),
    ).rejects.toMatchObject({ code: "conflict" });
    const { GET: blind } = await import(
      "@/app/api/workspace/learning/evals/[id]/blind/route"
    );
    const res = await blind(
      new Request(
        `https://vantage.test/x?workspaceId=${DEV_WORKSPACE_ID}&community=hacker-news&threadId=${holdoutThread}`,
      ),
      { params: Promise.resolve({ id: run.id }) },
    );
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).not.toContain(TRAIN_WHY_SENTINEL);
  });

  it("re-applies the learning gate to cached cards: exclude invalidates, restore replays", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread!, {
      why: HOLDOUT_WHY_SENTINEL,
    });
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    await memoryExemplarStore.exclude(DEV_WORKSPACE_ID, train.id);
    await expect(
      engine.blindCards(DEV_WORKSPACE_ID, run.id, "hacker-news", holdoutThread!),
    ).rejects.toMatchObject({ code: "conflict" });
    await memoryExemplarStore.restore(DEV_WORKSPACE_ID, train.id);
    const replayed = await engine.blindCards(
      DEV_WORKSPACE_ID, run.id, "hacker-news", holdoutThread!,
    );
    expect(JSON.stringify(replayed)).toContain(TRAIN_WHY_SENTINEL);
  });

  it("refuses to start without holdout threads or for a rejected proposal", async () => {
    const { engine, train } = await setupTrain();
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    await expect(
      engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 1 }),
    ).rejects.toMatchObject({ code: "invalid" });
    await engine.decide(DEV_WORKSPACE_ID, proposal.id, "reject", "liam");
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread);
    await expect(
      engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 1 }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("evaluates a community-scoped skill only on its own community's holdout", async () => {
    const { engine, train } = await setupTrain();
    const [hnHoldout] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", hnHoldout!);
    const [redditHoldout] = await threadIdsOn("holdout", 1, "reddit");
    await saveExemplar(DEV_WORKSPACE_ID, "reddit", redditHoldout!, {
      source: {
        community: "reddit",
        threadId: redditHoldout!,
        permalink: `https://reddit.com/r/dev/comments/${redditHoldout}`,
        postedAt: "2026-05-14T09:30:00.000Z",
      },
      why: "REDDIT-HOLDOUT-SENTINEL",
    });
    const [redditTrain] = await threadIdsOn("train", 1, "reddit");
    await saveExemplar(DEV_WORKSPACE_ID, "reddit", redditTrain!, {
      source: {
        community: "reddit",
        threadId: redditTrain!,
        permalink: `https://reddit.com/r/dev/comments/${redditTrain}`,
        postedAt: "2026-05-14T09:30:00.000Z",
      },
      why: "REDDIT-TRAIN-SENTINEL",
    });
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    expect(run.threads.length).toBe(1);
    expect(run.threads.every((t) => t.community === "hacker-news")).toBe(true);
    const serialized = JSON.stringify(run.candidates);
    expect(serialized).not.toContain("REDDIT-TRAIN-SENTINEL");
    expect(serialized).not.toContain("REDDIT-HOLDOUT-SENTINEL");
  });

  it("rejects a fractional lift target at the engine and the route", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread!);
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    await expect(
      engine.startEval(DEV_WORKSPACE_ID, {
        proposalId: proposal.id,
        seed: 1,
        liftTargetPp: 12.5,
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    const { POST } = await import("@/app/api/workspace/learning/evals/route");
    const res = await POST(
      jsonPost("https://vantage.test/x", {
        workspaceId: DEV_WORKSPACE_ID,
        proposalId: proposal.id,
        seed: 1,
        liftTargetPp: 12.5,
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
  });
});

describe("human blinded scoring with explicit denominators", () => {
  it("counts preferences per arm over scoredThreads and reports lift in pp", async () => {
    const { engine, run } = await happyPath();
    const summary = await engine.summary(DEV_WORKSPACE_ID, run.id);
    expect(summary.denominators).toEqual({ totalThreads: 2, scoredThreads: 2 });
    expect(summary.arms.proposed_skill.preferences).toBe(2);
    expect(summary.arms.proposed_skill.preferenceRate).toBe(1);
    expect(summary.arms.baseline.preferences).toBe(0);
    expect(summary.arms.baseline.preferenceRate).toBe(0);
    expect(summary.liftPp.proposed_skill).toBe(100);
    expect(summary.arms.proposed_skill.costUsd).toBe(0);
    expect(summary.arms.proposed_skill.latencyMs).toBeGreaterThanOrEqual(0);
    const stored = await engine.getEval(DEV_WORKSPACE_ID, run.id);
    expect(stored?.status).toBe("complete");
  });

  it("counts 'none' in the denominator but prefers no arm; partial scoring is explicit", async () => {
    const { engine, train } = await setupTrain();
    const holdoutThreads = await threadIdsOn("holdout", 2);
    for (const threadId of holdoutThreads) {
      await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", threadId);
    }
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 3 });
    const t0 = run.threads[0]!;
    await engine.score(DEV_WORKSPACE_ID, run.id, {
      community: t0.community,
      threadId: t0.threadId,
      preferred: "none",
      actor: "human-reviewer",
    });
    const partial = await engine.summary(DEV_WORKSPACE_ID, run.id);
    expect(partial.denominators).toEqual({ totalThreads: 2, scoredThreads: 1 });
    expect(partial.arms.baseline.preferences).toBe(0);
    expect(partial.arms.proposed_skill.preferenceRate).toBe(0);
    expect(partial.gate.ok).toBe(false);
    expect(partial.gate.reasons).toContain("incomplete_scoring");
    // Idempotent identical re-score; conflicting re-score is a 409-style conflict.
    await engine.score(DEV_WORKSPACE_ID, run.id, {
      community: t0.community,
      threadId: t0.threadId,
      preferred: "none",
      actor: "human-reviewer",
    });
    const still = await engine.summary(DEV_WORKSPACE_ID, run.id);
    expect(still.denominators.scoredThreads).toBe(1);
    await expect(
      engine.score(DEV_WORKSPACE_ID, run.id, {
        community: t0.community,
        threadId: t0.threadId,
        preferred: "A",
        actor: "human-reviewer",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("counts critical regressions only where the baseline was not flagged", async () => {
    const { engine, train } = await setupTrain();
    const holdoutThreads = await threadIdsOn("holdout", 2);
    for (const threadId of holdoutThreads) {
      await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", threadId);
    }
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 5 });
    const { threadKey } = await loadEngine();
    const labelFor = (thread: { community: string; threadId: string }, arm: string) => {
      const order = run.orders[threadKey(thread.community, thread.threadId)]!;
      return (["A", "B", "C"] as const)[order.indexOf(arm as never)];
    };
    const [t0, t1] = run.threads as [(typeof run.threads)[0], (typeof run.threads)[0]];
    // Thread 0: proposed arm has a critical citation issue the baseline lacks.
    await engine.score(DEV_WORKSPACE_ID, run.id, {
      community: t0.community,
      threadId: t0.threadId,
      preferred: labelFor(t0, "proposed_skill"),
      criticalCitation: [labelFor(t0, "proposed_skill")],
      actor: "human-reviewer",
    });
    // Thread 1: both arms flagged → pre-existing issue, NOT a regression.
    await engine.score(DEV_WORKSPACE_ID, run.id, {
      community: t1.community,
      threadId: t1.threadId,
      preferred: labelFor(t1, "proposed_skill"),
      criticalPolicy: [labelFor(t1, "proposed_skill"), labelFor(t1, "baseline")],
      actor: "human-reviewer",
    });
    const summary = await engine.summary(DEV_WORKSPACE_ID, run.id);
    expect(summary.arms.proposed_skill.criticalCitationRegressions).toBe(1);
    expect(summary.arms.proposed_skill.criticalPolicyRegressions).toBe(0);
    expect(summary.gate.ok).toBe(false);
    expect(summary.gate.reasons).toContain("critical_citation_regression");
    expect(summary.liftPp.proposed_skill).toBe(100);
  });
});

describe("hard promotion gate", () => {
  it("refuses promotion without explicit human approval", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread);
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    const { threadKey } = await loadEngine();
    const order = run.orders[threadKey("hacker-news", holdoutThread)]!;
    await engine.score(DEV_WORKSPACE_ID, run.id, {
      community: "hacker-news",
      threadId: holdoutThread,
      preferred: (["A", "B", "C"] as const)[order.indexOf("proposed_skill")],
      actor: "human-reviewer",
    });
    await expect(
      engine.promote(DEV_WORKSPACE_ID, proposal.id, "liam"),
    ).rejects.toMatchObject({ code: "gate_failed", reasons: expect.arrayContaining(["not_approved"]) });
    expect(await engine.activeVersion(DEV_WORKSPACE_ID, "hacker-news")).toBeNull();
  });

  it("refuses promotion without an eval, and below a configurable lift target", async () => {
    const { engine, train } = await setupTrain();
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    await engine.decide(DEV_WORKSPACE_ID, proposal.id, "approve", "liam");
    await expect(
      engine.promote(DEV_WORKSPACE_ID, proposal.id, "liam"),
    ).rejects.toMatchObject({ code: "gate_failed", reasons: expect.arrayContaining(["no_eval"]) });

    // Lift 50pp (proposed preferred on 1 of 2, the other 'none'): fails a 60pp
    // target, passes a 50pp target — the lift gate is configurable per run.
    const holdoutThreads = await threadIdsOn("holdout", 2);
    for (const threadId of holdoutThreads) {
      await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", threadId);
    }
    const p2 = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: `${DIFF_SENTINEL}-2`,
      exemplarIds: [train.id],
    });
    await engine.decide(DEV_WORKSPACE_ID, p2.id, "approve", "liam");
    const { threadKey } = await loadEngine();
    const scoreForLift = async (target: number) => {
      const r = await engine.startEval(DEV_WORKSPACE_ID, {
        proposalId: p2.id,
        seed: 9,
        liftTargetPp: target,
      });
      const [t0, t1] = r.threads as [(typeof r.threads)[0], (typeof r.threads)[0]];
      const order = r.orders[threadKey(t0.community, t0.threadId)]!;
      const label = (["A", "B", "C"] as const)[order.indexOf("proposed_skill")];
      await engine.score(DEV_WORKSPACE_ID, r.id, {
        community: t0.community,
        threadId: t0.threadId,
        preferred: label,
        actor: "human-reviewer",
      });
      await engine.score(DEV_WORKSPACE_ID, r.id, {
        community: t1.community,
        threadId: t1.threadId,
        preferred: "none",
        actor: "human-reviewer",
      });
      return r;
    };
    const strict = await scoreForLift(60);
    const strictSummary = await engine.summary(DEV_WORKSPACE_ID, strict.id);
    expect(strictSummary.liftPp.proposed_skill).toBe(50);
    expect(strictSummary.gate.ok).toBe(false);
    expect(strictSummary.gate.reasons).toContain("lift_below_target");
    await expect(
      engine.promote(DEV_WORKSPACE_ID, p2.id, "liam"),
    ).rejects.toMatchObject({
      code: "gate_failed",
      reasons: expect.arrayContaining(["lift_below_target"]),
    });
    const pilot = await scoreForLift(50);
    expect((await engine.summary(DEV_WORKSPACE_ID, pilot.id)).gate.ok).toBe(true);
    const promoted = await engine.promote(DEV_WORKSPACE_ID, p2.id, "liam");
    expect(promoted.status).toBe("promoted");
  });

  it("promotionGate is pure and pins every reason code", async () => {
    const { promotionGate } = await loadEngine();
    const ok = promotionGate({
      status: "approved",
      denominators: { totalThreads: 2, scoredThreads: 2 },
      criticalCitationRegressions: 0,
      criticalPolicyRegressions: 0,
      liftPp: 10,
      liftTargetPp: 10,
    });
    expect(ok).toEqual({ ok: true, reasons: [] });
    const bad = promotionGate({
      status: "proposed",
      denominators: { totalThreads: 2, scoredThreads: 1 },
      criticalCitationRegressions: 1,
      criticalPolicyRegressions: 2,
      liftPp: 3,
      liftTargetPp: 10,
    });
    expect(bad.ok).toBe(false);
    expect(bad.reasons).toEqual([
      "not_approved",
      "incomplete_scoring",
      "critical_citation_regression",
      "critical_policy_regression",
      "lift_below_target",
    ]);
  });

  it("allows promotion at exactly the lift target (integer-count math, 10 threads)", async () => {
    const { engine, train } = await setupTrain();
    const holdoutThreads = await threadIdsOn("holdout", 10);
    for (const threadId of holdoutThreads) {
      await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", threadId);
    }
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    await engine.decide(DEV_WORKSPACE_ID, proposal.id, "approve", "liam");
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    const { threadKey } = await loadEngine();
    // 3 preferences for proposed, 2 for baseline, 5 none → exactly +10pp.
    for (const [i, thread] of run.threads.entries()) {
      const order = run.orders[threadKey(thread.community, thread.threadId)]!;
      const labelOf = (arm: (typeof order)[number]) =>
        (["A", "B", "C"] as const)[order.indexOf(arm)];
      const preferred =
        i < 3 ? labelOf("proposed_skill") : i < 5 ? labelOf("baseline") : ("none" as const);
      await engine.score(DEV_WORKSPACE_ID, run.id, {
        community: thread.community,
        threadId: thread.threadId,
        preferred,
        actor: "human-reviewer",
      });
    }
    const summary = await engine.summary(DEV_WORKSPACE_ID, run.id);
    expect(summary.denominators).toEqual({ totalThreads: 10, scoredThreads: 10 });
    expect(summary.liftPp.proposed_skill).toBe(10);
    expect(summary.gate.ok).toBe(true);
    const promoted = await engine.promote(DEV_WORKSPACE_ID, proposal.id, "liam");
    expect(promoted.status).toBe("promoted");
  });
});

describe("idempotent promotion and instant rollback", () => {
  it("promotes once, keeps the second call a no-op, and supersedes the prior active", async () => {
    const { engine, proposal } = await happyPath();
    const promoted = await engine.promote(DEV_WORKSPACE_ID, proposal.id, "liam");
    expect(promoted.status).toBe("promoted");
    expect(promoted.promotedAt).toBeTruthy();
    const again = await engine.promote(DEV_WORKSPACE_ID, proposal.id, "liam");
    expect(again).toEqual(promoted);
    expect(await engine.activeVersion(DEV_WORKSPACE_ID, "hacker-news")).toEqual(promoted);
    expect((await engine.listProposals(DEV_WORKSPACE_ID)).length).toBe(1);

    // A second approved+proven version supersedes the first, keeping lineage.
    const v2 = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: `${DIFF_SENTINEL}-v2`,
      exemplarIds: promoted.exemplarIds,
      baseVersionId: promoted.id,
    });
    await engine.decide(DEV_WORKSPACE_ID, v2.id, "approve", "liam");
    const run2 = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: v2.id, seed: 7 });
    const { threadKey } = await loadEngine();
    for (const thread of run2.threads) {
      const order = run2.orders[threadKey(thread.community, thread.threadId)]!;
      await engine.score(DEV_WORKSPACE_ID, run2.id, {
        community: thread.community,
        threadId: thread.threadId,
        preferred: (["A", "B", "C"] as const)[order.indexOf("proposed_skill")],
        actor: "human-reviewer",
      });
    }
    const promoted2 = await engine.promote(DEV_WORKSPACE_ID, v2.id, "liam");
    expect(promoted2.parentVersionId).toBe(promoted.id);
    const superseded = await engine.getProposal(DEV_WORKSPACE_ID, promoted.id);
    expect(superseded?.status).toBe("superseded");
    expect(await engine.activeVersion(DEV_WORKSPACE_ID, "hacker-news")).toEqual(promoted2);
  });

  it("rolls back instantly to the parent, then to baseline, keeping all versions", async () => {
    const { engine, proposal } = await happyPath();
    const v1 = await engine.promote(DEV_WORKSPACE_ID, proposal.id, "liam");
    const v2 = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: `${DIFF_SENTINEL}-v2`,
      exemplarIds: v1.exemplarIds,
      baseVersionId: v1.id,
    });
    await engine.decide(DEV_WORKSPACE_ID, v2.id, "approve", "liam");
    const run2 = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: v2.id, seed: 7 });
    const { threadKey } = await loadEngine();
    for (const thread of run2.threads) {
      const order = run2.orders[threadKey(thread.community, thread.threadId)]!;
      await engine.score(DEV_WORKSPACE_ID, run2.id, {
        community: thread.community,
        threadId: thread.threadId,
        preferred: (["A", "B", "C"] as const)[order.indexOf("proposed_skill")],
        actor: "human-reviewer",
      });
    }
    await engine.promote(DEV_WORKSPACE_ID, v2.id, "liam");

    const back = await engine.rollback(DEV_WORKSPACE_ID, "hacker-news", "liam");
    expect(back.rolledBack.id).toBe(v2.id);
    expect(back.rolledBack.status).toBe("rolled_back");
    expect(back.active?.id).toBe(v1.id);
    expect(back.active?.status).toBe("promoted");
    expect(await engine.activeVersion(DEV_WORKSPACE_ID, "hacker-news")).toEqual(back.active);

    const toBaseline = await engine.rollback(DEV_WORKSPACE_ID, "hacker-news", "liam");
    expect(toBaseline.active).toBeNull();
    expect(toBaseline.rolledBack.id).toBe(v1.id);
    // Lineage is preserved, never deleted.
    expect((await engine.listProposals(DEV_WORKSPACE_ID)).length).toBe(2);
    await expect(
      engine.rollback(DEV_WORKSPACE_ID, "hacker-news", "liam"),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      engine.rollback(OTHER_WORKSPACE_ID, "hacker-news", "liam"),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("never re-activates a rejected or never-decided parent on rollback", async () => {
    const { engine, train } = await setupTrain();
    const [holdoutThread] = await threadIdsOn("holdout", 1);
    await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", holdoutThread!);
    const { threadKey } = await loadEngine();
    const proveAndPromote = async (baseVersionId: string | null) => {
      const v = await engine.propose(DEV_WORKSPACE_ID, {
        community: "hacker-news",
        kind: "fix",
        diff: `${DIFF_SENTINEL}-${baseVersionId ?? "root"}`,
        exemplarIds: [train.id],
        ...(baseVersionId ? { baseVersionId } : {}),
      });
      await engine.decide(DEV_WORKSPACE_ID, v.id, "approve", "liam");
      const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: v.id, seed: 7 });
      for (const thread of run.threads) {
        const order = run.orders[threadKey(thread.community, thread.threadId)]!;
        await engine.score(DEV_WORKSPACE_ID, run.id, {
          community: thread.community,
          threadId: thread.threadId,
          preferred: (["A", "B", "C"] as const)[order.indexOf("proposed_skill")],
          actor: "human-reviewer",
        });
      }
      await engine.promote(DEV_WORKSPACE_ID, v.id, "liam");
      return v;
    };
    // A rejected parent must never become active through rollback.
    const rejected = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    await engine.decide(DEV_WORKSPACE_ID, rejected.id, "reject", "liam");
    await proveAndPromote(rejected.id);
    const back = await engine.rollback(DEV_WORKSPACE_ID, "hacker-news", "liam");
    expect(back.active).toBeNull();
    expect((await engine.getProposal(DEV_WORKSPACE_ID, rejected.id))?.status).toBe("rejected");
    // A never-decided parent likewise falls back to the fixed baseline.
    const undecided = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: `${DIFF_SENTINEL}-undecided`,
      exemplarIds: [train.id],
    });
    await proveAndPromote(undecided.id);
    const back2 = await engine.rollback(DEV_WORKSPACE_ID, "hacker-news", "liam");
    expect(back2.active).toBeNull();
    expect((await engine.getProposal(DEV_WORKSPACE_ID, undecided.id))?.status).toBe("proposed");
  });

  it("keeps the approver, and records the promoter, gating run and rollback actor", async () => {
    const { engine, run, proposal } = await happyPath();
    const promoted = await engine.promote(DEV_WORKSPACE_ID, proposal.id, "liam");
    expect(promoted.actor).toBe("human-reviewer"); // the approver is never overwritten
    expect(promoted.promotedBy).toBe("liam");
    expect(promoted.evalRunId).toBe(run.id);
    const back = await engine.rollback(DEV_WORKSPACE_ID, "hacker-news", "ops");
    expect(back.rolledBack.rolledBackBy).toBe("ops");
    expect(back.rolledBack.rolledBackAt).toBeTruthy();
  });
});

describe("summaries and telemetry are aggregates only", () => {
  it("summary JSON never contains exemplar/diff/rationale text or permalinks", async () => {
    const { engine, run } = await happyPath();
    const summary = await engine.summary(DEV_WORKSPACE_ID, run.id);
    const serialized = JSON.stringify(summary);
    for (const sentinel of ALL_TEXT_SENTINELS) {
      expect(serialized).not.toContain(sentinel);
    }
    expect(serialized).not.toContain("news.ycombinator.com");
    expect(serialized).not.toContain("item-90");
  });

  it("route telemetry captures ids/counts only, never raw text", async () => {
    const { POST: proposeRoute } = await import("@/app/api/workspace/learning/proposals/route");
    const { PATCH: decideRoute } = await import(
      "@/app/api/workspace/learning/proposals/[id]/route"
    );
    const { POST: evalRoute } = await import("@/app/api/workspace/learning/evals/route");
    const { POST: scoreRoute } = await import(
      "@/app/api/workspace/learning/evals/[id]/scores/route"
    );
    const { POST: rollbackRoute } = await import("@/app/api/workspace/learning/rollback/route");
    const { engine, train } = await setupTrain();
    const holdoutThreads = await threadIdsOn("holdout", 1);
    for (const threadId of holdoutThreads) {
      await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", threadId);
    }
    const created = await proposeRoute(
      jsonPost("https://vantage.test/api/workspace/learning/proposals", {
        workspaceId: DEV_WORKSPACE_ID,
        community: "hacker-news",
        kind: "fix",
        diff: DIFF_SENTINEL,
        exemplarIds: [train.id],
        rationale: RATIONALE_SENTINEL,
      }),
    );
    expect(created.status).toBe(201);
    const proposalId = ((await created.json()) as { proposal: { id: string } }).proposal.id;
    await decideRoute(
      jsonPatch(`https://vantage.test/api/workspace/learning/proposals/${proposalId}`, {
        workspaceId: DEV_WORKSPACE_ID,
        action: "approve",
      }),
      { params: Promise.resolve({ id: proposalId }) },
    );
    const evalRes = await evalRoute(
      jsonPost("https://vantage.test/api/workspace/learning/evals", {
        workspaceId: DEV_WORKSPACE_ID,
        proposalId,
        seed: 7,
      }),
    );
    expect(evalRes.status).toBe(201);
    const runId = ((await evalRes.json()) as { eval: { id: string } }).eval.id;
    const run = await engine.getEval(DEV_WORKSPACE_ID, runId);
    const { threadKey } = await loadEngine();
    const thread = run!.threads[0]!;
    const order = run!.orders[threadKey(thread.community, thread.threadId)]!;
    await scoreRoute(
      jsonPost(`https://vantage.test/api/workspace/learning/evals/${runId}/scores`, {
        workspaceId: DEV_WORKSPACE_ID,
        community: thread.community,
        threadId: thread.threadId,
        preferred: (["A", "B", "C"] as const)[order.indexOf("proposed_skill")],
      }),
      { params: Promise.resolve({ id: runId }) },
    );
    const promoted = await decideRoute(
      jsonPatch(`https://vantage.test/api/workspace/learning/proposals/${proposalId}`, {
        workspaceId: DEV_WORKSPACE_ID,
        action: "promote",
      }),
      { params: Promise.resolve({ id: proposalId }) },
    );
    expect(promoted.status).toBe(200);
    await rollbackRoute(
      jsonPost("https://vantage.test/api/workspace/learning/rollback", {
        workspaceId: DEV_WORKSPACE_ID,
        community: "hacker-news",
      }),
    );

    expect(captureSpy.mock.calls.map((call) => call[0])).toEqual([
      "learning_skill_proposed",
      "learning_skill_decided",
      "learning_eval_started",
      "learning_eval_scored",
      "learning_skill_promoted",
      "learning_skill_rolled_back",
    ]);
    for (const call of captureSpy.mock.calls) {
      const properties = call[2] as Record<string, unknown>;
      expect(properties.workspaceId).toBe(DEV_WORKSPACE_ID);
      for (const value of Object.values(properties)) {
        expect(["string", "number"]).toContain(typeof value);
      }
    }
    const serialized = JSON.stringify(captureSpy.mock.calls);
    for (const sentinel of ALL_TEXT_SENTINELS) {
      expect(serialized).not.toContain(sentinel);
    }
    expect(serialized).not.toContain("news.ycombinator.com");
  });
});

function jsonPost(url: string, body: unknown): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
function jsonPatch(url: string, body: unknown): Request {
  return new Request(url, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("REST routes: workspace-scoped learning API", () => {
  const proposalBody = (trainId: string) => ({
    workspaceId: DEV_WORKSPACE_ID,
    community: "hacker-news",
    kind: "fix",
    diff: DIFF_SENTINEL,
    exemplarIds: [trainId],
  });

  it("400s invalid bodies and 403s foreign workspaces on every route", async () => {
    const { POST: propose, GET: list } = await import(
      "@/app/api/workspace/learning/proposals/route"
    );
    const { PATCH } = await import("@/app/api/workspace/learning/proposals/[id]/route");
    const { POST: startEval } = await import("@/app/api/workspace/learning/evals/route");
    const { GET: summary } = await import("@/app/api/workspace/learning/evals/[id]/route");
    const { GET: blind } = await import("@/app/api/workspace/learning/evals/[id]/blind/route");
    const { POST: score } = await import("@/app/api/workspace/learning/evals/[id]/scores/route");
    const { POST: rollback } = await import("@/app/api/workspace/learning/rollback/route");
    const { train } = await setupTrain();
    const id = "00000000-0000-4000-8000-000000000099";
    const ctx = { params: Promise.resolve({ id }) };

    expect((await list(new Request("https://vantage.test/x"))).status).toBe(400);
    expect(
      (await list(new Request(`https://vantage.test/x?workspaceId=${OTHER_WORKSPACE_ID}`)))
        .status,
    ).toBe(403);
    for (const body of [
      { ...proposalBody(train.id), kind: "rewrite" },
      { ...proposalBody(train.id), diff: "" },
      { ...proposalBody(train.id), exemplarIds: [] },
      { ...proposalBody(train.id), workspaceId: OTHER_WORKSPACE_ID },
    ]) {
      const res = await propose(jsonPost("https://vantage.test/x", body));
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(body.workspaceId === OTHER_WORKSPACE_ID ? 403 : 400);
    }
    expect(
      (await PATCH(jsonPatch(`https://vantage.test/x/${id}`, { workspaceId: DEV_WORKSPACE_ID, action: "silent_rewrite" }), ctx)).status,
    ).toBe(400);
    expect(
      (await PATCH(jsonPatch(`https://vantage.test/x/${id}`, { workspaceId: OTHER_WORKSPACE_ID, action: "approve" }), ctx)).status,
    ).toBe(403);
    expect(
      (await startEval(jsonPost("https://vantage.test/x", { workspaceId: DEV_WORKSPACE_ID, proposalId: id, seed: 1.5 }))).status,
    ).toBe(400);
    expect(
      (await startEval(jsonPost("https://vantage.test/x", { workspaceId: OTHER_WORKSPACE_ID, proposalId: id, seed: 1 }))).status,
    ).toBe(403);
    expect(
      (await summary(new Request(`https://vantage.test/x?workspaceId=${OTHER_WORKSPACE_ID}`), ctx)).status,
    ).toBe(403);
    expect(
      (await blind(new Request(`https://vantage.test/x?workspaceId=${DEV_WORKSPACE_ID}`), ctx)).status,
    ).toBe(400);
    expect(
      (await score(jsonPost(`https://vantage.test/x/${id}/scores`, { workspaceId: DEV_WORKSPACE_ID, community: "hacker-news", threadId: "t", preferred: "D" }), ctx)).status,
    ).toBe(400);
    expect(
      (await rollback(jsonPost("https://vantage.test/x", { workspaceId: OTHER_WORKSPACE_ID, community: "hacker-news" }))).status,
    ).toBe(403);
  });

  it("404s unknown ids and 409s conflicts and gate failures with reason codes", async () => {
    const { PATCH } = await import("@/app/api/workspace/learning/proposals/[id]/route");
    const { GET: summary } = await import("@/app/api/workspace/learning/evals/[id]/route");
    const { POST: propose } = await import("@/app/api/workspace/learning/proposals/route");
    const { train } = await setupTrain();
    const missing = "00000000-0000-4000-8000-000000000099";
    const ctx = { params: Promise.resolve({ id: missing }) };
    const notFound = await PATCH(
      jsonPatch(`https://vantage.test/x/${missing}`, { workspaceId: DEV_WORKSPACE_ID, action: "approve" }),
      ctx,
    );
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({ error: "not_found" });
    expect(
      (await summary(new Request(`https://vantage.test/x?workspaceId=${DEV_WORKSPACE_ID}`), ctx)).status,
    ).toBe(404);

    const created = await propose(jsonPost("https://vantage.test/x", proposalBody(train.id)));
    const proposalId = ((await created.json()) as { proposal: { id: string } }).proposal.id;
    const realCtx = { params: Promise.resolve({ id: proposalId }) };
    // Promote without approval or eval → 409 gate_failed with reasons.
    const gated = await PATCH(
      jsonPatch(`https://vantage.test/x/${proposalId}`, { workspaceId: DEV_WORKSPACE_ID, action: "promote" }),
      realCtx,
    );
    expect(gated.status).toBe(409);
    const gatedBody = (await gated.json()) as { error: string; reasons: string[] };
    expect(gatedBody.error).toBe("gate_failed");
    expect(gatedBody.reasons).toEqual(expect.arrayContaining(["not_approved", "no_eval"]));
    // Approve then reject → conflict.
    await PATCH(
      jsonPatch(`https://vantage.test/x/${proposalId}`, { workspaceId: DEV_WORKSPACE_ID, action: "approve" }),
      realCtx,
    );
    const conflict = await PATCH(
      jsonPatch(`https://vantage.test/x/${proposalId}`, { workspaceId: DEV_WORKSPACE_ID, action: "reject" }),
      realCtx,
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "conflict" });
  });

  it("runs the full propose→eval→blind-score→approve→promote→rollback flow", async () => {
    const { POST: propose, GET: list } = await import(
      "@/app/api/workspace/learning/proposals/route"
    );
    const { PATCH } = await import("@/app/api/workspace/learning/proposals/[id]/route");
    const { POST: startEval } = await import("@/app/api/workspace/learning/evals/route");
    const { GET: summary } = await import("@/app/api/workspace/learning/evals/[id]/route");
    const { GET: blind } = await import("@/app/api/workspace/learning/evals/[id]/blind/route");
    const { POST: score } = await import("@/app/api/workspace/learning/evals/[id]/scores/route");
    const { POST: rollback } = await import("@/app/api/workspace/learning/rollback/route");
    const { engine, train } = await setupTrain();
    const holdoutThreads = await threadIdsOn("holdout", 2);
    for (const threadId of holdoutThreads) {
      await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", threadId);
    }
    const created = await propose(jsonPost("https://vantage.test/x", proposalBody(train.id)));
    expect(created.status).toBe(201);
    const proposalId = ((await created.json()) as { proposal: { id: string } }).proposal.id;
    const listed = await list(
      new Request(`https://vantage.test/x?workspaceId=${DEV_WORKSPACE_ID}`),
    );
    expect(((await listed.json()) as { proposals: { id: string }[] }).proposals.map((p) => p.id)).toEqual([proposalId]);

    const evalRes = await startEval(
      jsonPost("https://vantage.test/x", { workspaceId: DEV_WORKSPACE_ID, proposalId, seed: 7 }),
    );
    expect(evalRes.status).toBe(201);
    const evalBody = (await evalRes.json()) as {
      eval: { id: string; denominators: { totalThreads: number; scoredThreads: number } };
    };
    expect(evalBody.eval.denominators).toEqual({ totalThreads: 2, scoredThreads: 0 });
    const runId = evalBody.eval.id;
    const runCtx = { params: Promise.resolve({ id: runId }) };
    // The eval response must not leak the arm→label mapping: ANY arm name
    // (baseline or exemplar_retrieval included) reveals the proposed card by
    // elimination, so none of the three may appear anywhere in the response.
    const evalSerialized = JSON.stringify(evalBody);
    for (const arm of ["baseline", "exemplar_retrieval", "proposed_skill"]) {
      expect(evalSerialized).not.toContain(arm);
    }

    const run = await engine.getEval(DEV_WORKSPACE_ID, runId);
    const { threadKey } = await loadEngine();
    for (const thread of run!.threads) {
      const blindRes = await blind(
        new Request(
          `https://vantage.test/x?workspaceId=${DEV_WORKSPACE_ID}&community=${thread.community}&threadId=${thread.threadId}`,
        ),
        runCtx,
      );
      expect(blindRes.status).toBe(200);
      const cards = (await blindRes.json()) as { cards: { label: string; text: string }[] };
      expect(cards.cards.map((c) => c.label)).toEqual(["A", "B", "C"]);
      const order = run!.orders[threadKey(thread.community, thread.threadId)]!;
      const label = (["A", "B", "C"] as const)[order.indexOf("proposed_skill")];
      const scored = await score(
        jsonPost(`https://vantage.test/x/${runId}/scores`, {
          workspaceId: DEV_WORKSPACE_ID,
          community: thread.community,
          threadId: thread.threadId,
          preferred: label,
        }),
        runCtx,
      );
      expect(scored.status).toBe(200);
    }
    const summaryRes = await summary(
      new Request(`https://vantage.test/x?workspaceId=${DEV_WORKSPACE_ID}`),
      runCtx,
    );
    expect(summaryRes.status).toBe(200);
    const summaryBody = (await summaryRes.json()) as {
      summary: { denominators: { scoredThreads: number }; gate: { ok: boolean } };
    };
    expect(summaryBody.summary.denominators.scoredThreads).toBe(2);
    expect(summaryBody.summary.gate.ok).toBe(false); // not approved yet

    const ctx = { params: Promise.resolve({ id: proposalId }) };
    const approved = await PATCH(
      jsonPatch(`https://vantage.test/x/${proposalId}`, { workspaceId: DEV_WORKSPACE_ID, action: "approve" }),
      ctx,
    );
    expect(approved.status).toBe(200);
    const promoted = await PATCH(
      jsonPatch(`https://vantage.test/x/${proposalId}`, { workspaceId: DEV_WORKSPACE_ID, action: "promote" }),
      ctx,
    );
    expect(promoted.status).toBe(200);
    expect(((await promoted.json()) as { proposal: { status: string } }).proposal.status).toBe("promoted");
    const rolled = await rollback(
      jsonPost("https://vantage.test/x", { workspaceId: DEV_WORKSPACE_ID, community: "hacker-news" }),
    );
    expect(rolled.status).toBe(200);
    expect(((await rolled.json()) as { active: unknown }).active).toBeNull();
  });

  it("open eval summary is progress only — blind results stay server-side", async () => {
    const { GET: summary } = await import("@/app/api/workspace/learning/evals/[id]/route");
    const { engine, train } = await setupTrain();
    const holdoutThreads = await threadIdsOn("holdout", 2);
    for (const threadId of holdoutThreads) {
      await saveExemplar(DEV_WORKSPACE_ID, "hacker-news", threadId);
    }
    const proposal = await engine.propose(DEV_WORKSPACE_ID, {
      community: "hacker-news",
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
    });
    const run = await engine.startEval(DEV_WORKSPACE_ID, { proposalId: proposal.id, seed: 7 });
    const ctx = { params: Promise.resolve({ id: run.id }) };
    const url = `https://vantage.test/x?workspaceId=${DEV_WORKSPACE_ID}`;
    const progressShape = {
      runId: run.id,
      proposalId: proposal.id,
      status: "open",
      community: "hacker-news",
      denominators: { totalThreads: 2, scoredThreads: 0 },
    };
    // Fully open: exactly the progress counts, nothing else.
    const open = await summary(new Request(url), ctx);
    expect(open.status).toBe(200);
    const openBody = (await open.json()) as { summary: Record<string, unknown> };
    expect(openBody.summary).toEqual(progressShape);
    // Partially scored: still blind — no arm-attributed peeking mid-review.
    const { threadKey } = await loadEngine();
    const labelOfProposed = (thread: { community: string; threadId: string }) =>
      (["A", "B", "C"] as const)[
        run.orders[threadKey(thread.community, thread.threadId)]!.indexOf("proposed_skill")
      ];
    const t0 = run.threads[0]!;
    await engine.score(DEV_WORKSPACE_ID, run.id, {
      community: t0.community,
      threadId: t0.threadId,
      preferred: labelOfProposed(t0),
      actor: "human-reviewer",
    });
    const partial = await summary(new Request(url), ctx);
    expect(partial.status).toBe(200);
    const partialBody = (await partial.json()) as { summary: Record<string, unknown> };
    expect(partialBody.summary).toEqual({
      ...progressShape,
      denominators: { totalThreads: 2, scoredThreads: 1 },
    });
    for (const body of [openBody, partialBody]) {
      const serialized = JSON.stringify(body);
      for (const arm of ["baseline", "exemplar_retrieval", "proposed_skill"]) {
        expect(serialized).not.toContain(arm);
      }
      expect(serialized).not.toContain("liftPp");
      expect(serialized).not.toContain("seed");
      expect(serialized).not.toContain("arms");
      expect(serialized).not.toContain("gate");
    }
    // Every frozen thread scored: the full aggregate summary unlocks.
    const t1 = run.threads[1]!;
    await engine.score(DEV_WORKSPACE_ID, run.id, {
      community: t1.community,
      threadId: t1.threadId,
      preferred: labelOfProposed(t1),
      actor: "human-reviewer",
    });
    const complete = await summary(new Request(url), ctx);
    expect(complete.status).toBe(200);
    const completeBody = (await complete.json()) as {
      summary: {
        status: string;
        community: string;
        denominators: { totalThreads: number; scoredThreads: number };
        arms: Record<string, { preferences: number }>;
        liftPp: Record<string, number>;
        gate: { ok: boolean };
      };
    };
    expect(completeBody.summary.status).toBe("complete");
    expect(completeBody.summary.community).toBe("hacker-news");
    expect(completeBody.summary.denominators).toEqual({ totalThreads: 2, scoredThreads: 2 });
    expect(completeBody.summary.arms.proposed_skill!.preferences).toBe(2);
    expect(completeBody.summary.liftPp.proposed_skill).toBe(100);
    expect(completeBody.summary.gate.ok).toBe(false); // not approved yet
  });
});

describe("schema and approved migration", () => {
  it("defines learning tables scoped to the workspace", async () => {
    const { getTableName } = await import("drizzle-orm");
    const schema = await import("@/lib/db/schema");
    expect(getTableName(schema.learningSkillVersions)).toBe("learning_skill_versions");
    expect(getTableName(schema.learningEvalRuns)).toBe("learning_eval_runs");
    expect(getTableName(schema.learningEvalScores)).toBe("learning_eval_scores");
    expect(schema.learningSkillVersions.workspaceId).toBeTruthy();
    expect(schema.learningEvalRuns.workspaceId).toBeTruthy();
    expect(schema.learningEvalScores.workspaceId).toBeTruthy();
  });

  it("registers the approved learning migration in the applied journal", async () => {
    const journal = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "drizzle/meta/_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const tags = journal.entries.map((e) => e.tag);
    expect(tags).toContain("0005_learning");
    expect(tags).not.toContain("0004_learning");
    // Renumbered: 0004 belongs to #89's exemplars migration; learning is 0005.
    expect(
      fs.existsSync(path.join(process.cwd(), "drizzle/0004_learning.sql")),
    ).toBe(false);
    const migrationSql = fs.readFileSync(
      path.join(process.cwd(), "drizzle/0005_learning.sql"),
      "utf8",
    );
    expect(migrationSql).toContain('CREATE TABLE "learning_skill_versions"');
    expect(migrationSql).toContain('CREATE TABLE "learning_eval_runs"');
    expect(migrationSql).toContain('CREATE TABLE "learning_eval_scores"');
    expect(migrationSql).toContain("workspace_id");
    expect(migrationSql.toLowerCase()).toContain("unique");
    expect(migrationSql).toContain("0005_learning.sql");
  });

  it("pins workspace-scoped foreign keys for runs, scores and skill lineage", async () => {
    const migrationSql = fs.readFileSync(
      path.join(process.cwd(), "drizzle/0005_learning.sql"),
      "utf8",
    );
    // Composite FKs: the referenced row AND its workspace must match, so
    // orphaned or cross-workspace evals/scores/lineage cannot persist.
    for (const clause of [
      'FOREIGN KEY ("workspace_id","proposal_id") REFERENCES "public"."learning_skill_versions"("workspace_id","id")',
      'FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."learning_eval_runs"("workspace_id","id")',
      'FOREIGN KEY ("workspace_id","parent_version_id") REFERENCES "public"."learning_skill_versions"("workspace_id","id")',
      'FOREIGN KEY ("workspace_id","eval_run_id") REFERENCES "public"."learning_eval_runs"("workspace_id","id")',
    ]) {
      expect(migrationSql).toContain(clause);
    }
    const { getTableConfig } = await import("drizzle-orm/pg-core");
    const { getTableName } = await import("drizzle-orm");
    const schema = await import("@/lib/db/schema");
    const fks = (table: import("drizzle-orm/pg-core").PgTable) =>
      getTableConfig(table).foreignKeys.map((fk) => {
        const ref = fk.reference();
        return {
          columns: ref.columns.map((c) => c.name),
          foreignTable: getTableName(ref.foreignTable),
          foreignColumns: ref.foreignColumns.map((c) => c.name),
          onDelete: fk.onDelete ?? "no action",
        };
      });
    expect(fks(schema.learningEvalRuns)).toEqual(
      expect.arrayContaining([
        {
          columns: ["workspace_id", "proposal_id"],
          foreignTable: "learning_skill_versions",
          foreignColumns: ["workspace_id", "id"],
          onDelete: "cascade",
        },
      ]),
    );
    expect(fks(schema.learningEvalScores)).toEqual(
      expect.arrayContaining([
        {
          columns: ["workspace_id", "run_id"],
          foreignTable: "learning_eval_runs",
          foreignColumns: ["workspace_id", "id"],
          onDelete: "cascade",
        },
      ]),
    );
    expect(fks(schema.learningSkillVersions)).toEqual(
      expect.arrayContaining([
        {
          columns: ["workspace_id", "parent_version_id"],
          foreignTable: "learning_skill_versions",
          foreignColumns: ["workspace_id", "id"],
          onDelete: "no action",
        },
        {
          columns: ["workspace_id", "eval_run_id"],
          foreignTable: "learning_eval_runs",
          foreignColumns: ["workspace_id", "id"],
          onDelete: "no action",
        },
      ]),
    );
  });

  it("plan-doc contracts match the implemented types (audit chain, tracking, community)", async () => {
    const plan = fs.readFileSync(
      path.join(
        process.cwd(),
        "docs/superpowers/plans/2026-12-01-reviewed-learning-evals.md",
      ),
      "utf8",
    );
    const line = (prefix: string) => plan.split("\n").find((l) => l.startsWith(prefix));
    const skillVersion = line("SkillVersion {");
    expect(skillVersion).toBeTruthy();
    for (const field of ["promotedBy", "evalRunId", "rolledBackAt", "rolledBackBy"]) {
      expect(skillVersion).toContain(field);
    }
    expect(line("EvalRun {")).toContain("exemplarIds");
    expect(line("EvalSummary {")).toContain("community");
  });
});