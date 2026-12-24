import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getExemplarStore, splitForThread } from "@/lib/exemplars/store";
import { getLearningEngine, memoryLearningEngine, threadKey } from "@/lib/learning/engine";
import { describeWithDb } from "./helpers/db";
import { signInTestUser, type TestSession } from "./helpers/session";

const DIFF_SENTINEL = "NEON-SKILLDIFF-SENTINEL";
const RATIONALE_SENTINEL = "NEON-RATIONALE-SENTINEL";
const TRAIN_WHY_SENTINEL = "NEON-TRAINWHY-SENTINEL";
const HOLDOUT_WHY_SENTINEL = "NEON-HOLDOUTWHY-SENTINEL";

async function threadIdsOn(
  split: "train" | "holdout",
  count: number,
  community: string,
): Promise<string[]> {
  const found: string[] = [];
  for (let i = 0; found.length < count && i < 500; i += 1) {
    const threadId = `item-${i}`;
    if (splitForThread(community, threadId) === split) found.push(threadId);
  }
  expect(found.length).toBe(count);
  return found;
}

async function saveExemplar(
  workspaceId: string,
  community: string,
  threadId: string,
  why = TRAIN_WHY_SENTINEL,
) {
  return getExemplarStore().save(workspaceId, {
    source: {
      community,
      threadId,
      permalink: `https://example.test/${encodeURIComponent(community)}/${threadId}`,
      postedAt: "2026-05-14T09:30:00.000Z",
    },
    excerpt: "NEON-EXCERPT-SENTINEL",
    judgment: "preferred",
    why,
    tags: ["learning"],
    consent: { consentToStore: true, useForLearning: true },
    policyVersion: "reply-policy@3",
  });
}

function uniqueCommunity(prefix = "hn"): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

async function approveAndScoreProposal(
  workspaceId: string,
  proposalId: string,
  seed = 7,
): Promise<string> {
  const engine = getLearningEngine();
  await engine.decide(workspaceId, proposalId, "approve", "liam");
  const run = await engine.startEval(workspaceId, { proposalId, seed });
  for (const thread of run.threads) {
    const order = run.orders[threadKey(thread.community, thread.threadId)]!;
    const label = (["A", "B", "C"] as const)[order.indexOf("proposed_skill")];
    await engine.score(workspaceId, run.id, {
      community: thread.community,
      threadId: thread.threadId,
      preferred: label,
      actor: "human-reviewer",
    });
  }
  return run.id;
}

describeWithDb("Neon learning engine", () => {
  let owner: TestSession;
  let outsider: TestSession;
  let previousBackend: string | undefined;

  beforeAll(async () => {
    previousBackend = process.env.VANTAGE_BACKEND;
    process.env.VANTAGE_BACKEND = "neon";
    owner = await signInTestUser();
    outsider = await signInTestUser();
  }, 60_000);

  afterAll(() => {
    if (previousBackend === undefined) delete process.env.VANTAGE_BACKEND;
    else process.env.VANTAGE_BACKEND = previousBackend;
  });

  it("selects the Neon engine outside the memory backend", () => {
    expect(getLearningEngine()).not.toBe(memoryLearningEngine);
  });

  it("proposes, lists and decides idempotently with lineage and workspace isolation", async () => {
    const engine = getLearningEngine();
    const ws = owner.workspaceId;
    const community = uniqueCommunity();
    const [trainThread] = await threadIdsOn("train", 1, community);
    const [holdoutThread] = await threadIdsOn("holdout", 1, community);
    const train = await saveExemplar(ws, community, trainThread!);
    const holdout = await saveExemplar(ws, community, holdoutThread!, HOLDOUT_WHY_SENTINEL);

    const v1 = await engine.propose(ws, {
      community,
      kind: "specialize",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
      rationale: RATIONALE_SENTINEL,
    });
    expect(v1).toMatchObject({
      workspaceId: ws,
      community,
      version: 1,
      parentVersionId: null,
      kind: "specialize",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
      rationale: RATIONALE_SENTINEL,
      status: "proposed",
      decidedAt: null,
      actor: null,
      promotedAt: null,
      promotedBy: null,
      evalRunId: null,
      rolledBackAt: null,
      rolledBackBy: null,
    });
    expect(Number.isNaN(Date.parse(v1.createdAt))).toBe(false);

    expect((await engine.listProposals(ws)).map((p) => p.id)).toContain(v1.id);
    expect(await engine.getProposal(ws, v1.id)).toEqual(v1);
    expect(await engine.listProposals(outsider.workspaceId)).toEqual([]);
    expect(await engine.getProposal(outsider.workspaceId, v1.id)).toBeNull();

    // Holdout exemplars can never justify a diff.
    await expect(
      engine.propose(ws, {
        community,
        kind: "fix",
        diff: DIFF_SENTINEL,
        exemplarIds: [holdout.id],
      }),
    ).rejects.toMatchObject({ code: "invalid" });

    const v2 = await engine.propose(ws, {
      community,
      kind: "fix",
      diff: `${DIFF_SENTINEL}-v2`,
      exemplarIds: [train.id],
      baseVersionId: v1.id,
    });
    expect(v2.version).toBe(2);
    expect(v2.parentVersionId).toBe(v1.id);

    const approved = await engine.decide(ws, v1.id, "approve", "liam");
    expect(approved.status).toBe("approved");
    expect(approved.actor).toBe("liam");
    expect(approved.decidedAt).toBeTruthy();
    expect(await engine.decide(ws, v1.id, "approve", "liam")).toEqual(approved);
    await expect(engine.decide(ws, v1.id, "reject", "liam")).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(
      engine.decide(outsider.workspaceId, v1.id, "approve", "liam"),
    ).rejects.toMatchObject({ code: "not_found" });
  }, 60_000);

  it("runs blind eval, scoring, summary, promotion and rollback through Neon", async () => {
    const engine = getLearningEngine();
    const ws = owner.workspaceId;
    const community = uniqueCommunity();
    const [trainThread] = await threadIdsOn("train", 1, community);
    const holdoutThreads = await threadIdsOn("holdout", 2, community);
    const train = await saveExemplar(ws, community, trainThread!);
    for (const threadId of holdoutThreads) {
      await saveExemplar(ws, community, threadId, HOLDOUT_WHY_SENTINEL);
    }

    const proposal = await engine.propose(ws, {
      community,
      kind: "capture",
      diff: DIFF_SENTINEL,
      exemplarIds: [train.id],
      rationale: RATIONALE_SENTINEL,
    });

    // Promotion before approval/eval is refused by the same gate reasons.
    await expect(engine.promote(ws, proposal.id, "liam")).rejects.toMatchObject({
      code: "gate_failed",
      reasons: expect.arrayContaining(["not_approved", "no_eval"]),
    });

    await engine.decide(ws, proposal.id, "approve", "liam");
    const run = await engine.startEval(ws, { proposalId: proposal.id, seed: 7 });
    expect(run.threads.map((t) => t.threadId).sort()).toEqual([...holdoutThreads].sort());
    expect(run.liftTargetPp).toBe(10);
    expect(run.exemplarIds).toEqual([train.id]);
    expect(run.status).toBe("open");
    expect(await engine.getEval(ws, run.id)).toEqual(run);
    expect(await engine.getEval(outsider.workspaceId, run.id)).toBeNull();

    const serializedCandidates = JSON.stringify(run.candidates);
    expect(serializedCandidates).toContain(TRAIN_WHY_SENTINEL);
    expect(serializedCandidates).not.toContain(HOLDOUT_WHY_SENTINEL);

    const firstThread = run.threads[0]!;
    const blind = await engine.blindCards(
      ws,
      run.id,
      firstThread.community,
      firstThread.threadId,
    );
    expect(blind.cards.map((c) => c.label)).toEqual(["A", "B", "C"]);
    expect(JSON.stringify(blind)).not.toContain("proposed_skill");
    expect(JSON.stringify(blind)).not.toContain("baseline");
    await expect(
      engine.blindCards(outsider.workspaceId, run.id, firstThread.community, firstThread.threadId),
    ).rejects.toMatchObject({ code: "not_found" });

    for (const thread of run.threads) {
      const order = run.orders[threadKey(thread.community, thread.threadId)]!;
      const label = (["A", "B", "C"] as const)[order.indexOf("proposed_skill")];
      await engine.score(ws, run.id, {
        community: thread.community,
        threadId: thread.threadId,
        preferred: label,
        actor: "human-reviewer",
      });
      // Identical re-score is idempotent; a changed score conflicts.
      await expect(
        engine.score(ws, run.id, {
          community: thread.community,
          threadId: thread.threadId,
          preferred: label,
          actor: "human-reviewer",
        }),
      ).resolves.toMatchObject({ id: run.id });
      await expect(
        engine.score(ws, run.id, {
          community: thread.community,
          threadId: thread.threadId,
          preferred: label === "A" ? "B" : "A",
          actor: "human-reviewer",
        }),
      ).rejects.toMatchObject({ code: "conflict" });
    }

    const completed = await engine.getEval(ws, run.id);
    expect(completed?.status).toBe("complete");
    expect(completed?.scores).toHaveLength(2);

    const summary = await engine.summary(ws, run.id);
    expect(summary.denominators).toEqual({ totalThreads: 2, scoredThreads: 2 });
    expect(summary.arms.proposed_skill.preferences).toBe(2);
    expect(summary.arms.proposed_skill.preferenceRate).toBe(1);
    expect(summary.liftPp.proposed_skill).toBe(100);
    expect(summary.gate.ok).toBe(true);
    expect(JSON.stringify(summary)).not.toContain(DIFF_SENTINEL);
    expect(JSON.stringify(summary)).not.toContain(RATIONALE_SENTINEL);
    expect(JSON.stringify(summary)).not.toContain(TRAIN_WHY_SENTINEL);

    const promoted = await engine.promote(ws, proposal.id, "liam");
    expect(promoted.status).toBe("promoted");
    expect(promoted.promotedBy).toBe("liam");
    expect(promoted.evalRunId).toBe(run.id);
    expect(promoted.promotedAt).toBeTruthy();
    expect((await engine.promote(ws, proposal.id, "other")).promotedAt).toBe(
      promoted.promotedAt,
    );
    expect((await engine.activeVersion(ws, community))?.id).toBe(proposal.id);
    expect(await engine.activeVersion(outsider.workspaceId, community)).toBeNull();

    const rolled = await engine.rollback(ws, community, "liam");
    expect(rolled.active).toBeNull();
    expect(rolled.rolledBack.id).toBe(proposal.id);
    expect(rolled.rolledBack.status).toBe("rolled_back");
    expect(rolled.rolledBack.rolledBackBy).toBe("liam");
    expect(await engine.activeVersion(ws, community)).toBeNull();
    await expect(engine.rollback(outsider.workspaceId, community, "liam")).rejects.toMatchObject({
      code: "conflict",
    });
  }, 60_000);

  it("supersedes the prior promoted version and rolls back only to a previously gated parent", async () => {
    const engine = getLearningEngine();
    const ws = owner.workspaceId;
    const community = uniqueCommunity();
    const [trainThread] = await threadIdsOn("train", 1, community);
    const holdoutThreads = await threadIdsOn("holdout", 1, community);
    const train = await saveExemplar(ws, community, trainThread!);
    for (const threadId of holdoutThreads) {
      await saveExemplar(ws, community, threadId, HOLDOUT_WHY_SENTINEL);
    }

    const v1 = await engine.propose(ws, {
      community,
      kind: "fix",
      diff: `${DIFF_SENTINEL}-v1`,
      exemplarIds: [train.id],
    });
    const run1 = await approveAndScoreProposal(ws, v1.id, 7);
    const promoted1 = await engine.promote(ws, v1.id, "liam");
    expect(promoted1.evalRunId).toBe(run1);
    expect((await engine.activeVersion(ws, community))?.id).toBe(v1.id);

    const v2 = await engine.propose(ws, {
      community,
      kind: "specialize",
      diff: `${DIFF_SENTINEL}-v2`,
      exemplarIds: [train.id],
    });
    expect(v2.parentVersionId).toBe(v1.id);
    const run2 = await approveAndScoreProposal(ws, v2.id, 8);
    const promoted2 = await engine.promote(ws, v2.id, "liam");
    expect(promoted2.evalRunId).toBe(run2);
    expect((await engine.activeVersion(ws, community))?.id).toBe(v2.id);
    expect((await engine.getProposal(ws, v1.id))?.status).toBe("superseded");

    const firstRollback = await engine.rollback(ws, community, "liam");
    expect(firstRollback.rolledBack.id).toBe(v2.id);
    expect(firstRollback.active?.id).toBe(v1.id);
    expect(firstRollback.active?.status).toBe("promoted");
    expect((await engine.activeVersion(ws, community))?.id).toBe(v1.id);

    // v1's parent is the fixed baseline: rolling back again leaves no active rule.
    const secondRollback = await engine.rollback(ws, community, "liam");
    expect(secondRollback.rolledBack.id).toBe(v1.id);
    expect(secondRollback.active).toBeNull();
    expect(await engine.activeVersion(ws, community)).toBeNull();

    // Lineage is kept, not deleted.
    expect(await engine.getProposal(ws, v1.id)).toMatchObject({ status: "rolled_back" });
    expect(await engine.getProposal(ws, v2.id)).toMatchObject({ status: "rolled_back" });

    // A rejected parent was never gated, so rolling back past it returns to baseline.
    const rejected = await engine.propose(ws, {
      community,
      kind: "fix",
      diff: `${DIFF_SENTINEL}-rejected`,
      exemplarIds: [train.id],
    });
    await engine.decide(ws, rejected.id, "reject", "liam");
    const v3 = await engine.propose(ws, {
      community,
      kind: "fix",
      diff: `${DIFF_SENTINEL}-v3`,
      exemplarIds: [train.id],
      baseVersionId: rejected.id,
    });
    expect(v3.parentVersionId).toBe(rejected.id);
    await approveAndScoreProposal(ws, v3.id, 9);
    await engine.promote(ws, v3.id, "liam");
    const rejectedParentRollback = await engine.rollback(ws, community, "liam");
    expect(rejectedParentRollback.rolledBack.id).toBe(v3.id);
    expect(rejectedParentRollback.active).toBeNull();
    expect((await engine.getProposal(ws, rejected.id))?.status).toBe("rejected");
  }, 60_000);

  it("keeps workspaces isolated and never uses holdout exemplars for learning", async () => {
    const engine = getLearningEngine();
    const community = uniqueCommunity();
    const [trainThread] = await threadIdsOn("train", 1, community);
    const [holdoutThread] = await threadIdsOn("holdout", 1, community);
    const ownerTrain = await saveExemplar(owner.workspaceId, community, trainThread!);
    const ownerHoldout = await saveExemplar(
      owner.workspaceId,
      community,
      holdoutThread!,
      HOLDOUT_WHY_SENTINEL,
    );
    const outsiderTrain = await saveExemplar(outsider.workspaceId, community, trainThread!);

    const ownerLearning = await engine.retrieveLearningExemplars(owner.workspaceId);
    expect(ownerLearning.map((e) => e.id)).toContain(ownerTrain.id);
    expect(ownerLearning.map((e) => e.id)).not.toContain(ownerHoldout.id);
    expect(ownerLearning.map((e) => e.id)).not.toContain(outsiderTrain.id);

    const outsiderLearning = await engine.retrieveLearningExemplars(outsider.workspaceId);
    expect(outsiderLearning.map((e) => e.id)).toEqual([outsiderTrain.id]);

    const proposal = await engine.propose(owner.workspaceId, {
      community,
      kind: "fix",
      diff: DIFF_SENTINEL,
      exemplarIds: [ownerTrain.id],
    });
    const run = await engine.startEval(owner.workspaceId, {
      proposalId: proposal.id,
      seed: 7,
    });
    expect(run.threads.map((t) => t.threadId)).toEqual([holdoutThread]);
    const serialized = JSON.stringify(run);
    expect(serialized).toContain(TRAIN_WHY_SENTINEL);
    expect(serialized).not.toContain(HOLDOUT_WHY_SENTINEL);

    // The outsider cannot read or score the owner's run or proposal.
    await expect(engine.summary(outsider.workspaceId, run.id)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      engine.score(outsider.workspaceId, run.id, {
        community,
        threadId: holdoutThread!,
        preferred: "A",
        actor: "outsider",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      engine.promote(outsider.workspaceId, proposal.id, "outsider"),
    ).rejects.toMatchObject({ code: "not_found" });
  }, 60_000);
});
