import { beforeEach, describe, expect, it } from "vitest";

import {
  BRIEF_EXPERIMENT_VERSION,
  briefExperimentPromotionGate,
  exemplarFingerprint,
  getBriefExperimentHarness,
  memoryBriefExperimentHarness,
  replayPairwiseClef2,
  resetBriefExperimentMemoryStore,
  type BriefExperimentCaseInput,
  type BriefExperimentConfigInput,
  type BriefExperimentSnapshot,
  type BriefRunner,
  type BriefRunnerInput,
} from "@/lib/eval/brief-experiments";
import {
  memoryExemplarStore,
  resetExemplarMemoryStore,
  splitForThread,
} from "@/lib/exemplars/store";
import type { SaveExemplarInput } from "@/lib/exemplars/types";
import { BLIND_LABELS, type BlindLabel } from "@/lib/learning/types";
import type {
  EvidencePassage,
  JudgeInput,
  JudgeResult,
  SemanticJudge,
} from "@/lib/verification/claim-receipts";

const DEV = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const NOW = new Date("2026-12-01T00:00:00.000Z");

const SENTINELS = {
  staticWhy: "STATIC-WHY-SENTINEL-ALPHA",
  founderDiff: "FOUNDER-DIFF-SENTINEL-BETA",
  holdout: "HOLDOUT-SENTINEL-GAMMA",
  excluded: "EXCLUDED-SENTINEL-DELTA",
  optOut: "OPTOUT-SENTINEL-EPSILON",
  foreign: "FOREIGN-SENTINEL-ZETA",
  foreignEvidence: "FOREIGN-EVIDENCE-SENTINEL-ETA",
  gateStage: "GATESTAGE-SENTINEL-THETA",
};

function trainThread(prefix: string): string {
  for (let i = 0; i < 500; i += 1) {
    const id = `${prefix}-train-${i}`;
    if (splitForThread("r/SaaS", id) === "train") return id;
  }
  throw new Error("no train thread found");
}

function holdoutThread(prefix: string): string {
  for (let i = 0; i < 500; i += 1) {
    const id = `${prefix}-holdout-${i}`;
    if (splitForThread("r/SaaS", id) === "holdout") return id;
  }
  throw new Error("no holdout thread found");
}

function passage(
  text = "Acme CLI supports Windows 11 and macOS 14.",
  overrides: Partial<EvidencePassage> = {},
): EvidencePassage {
  return {
    passageId: "p1",
    workspaceId: DEV,
    text,
    canonicalUrl: "https://docs.acme.dev/cli/platforms",
    effectiveDate: "2026-11-01",
    ...overrides,
  };
}

function caseInput(
  n: number,
  overrides: Partial<BriefExperimentCaseInput> = {},
): BriefExperimentCaseInput {
  return {
    caseId: `case-${n}`,
    platform: "reddit",
    community: "r/SaaS",
    threadId: `case-thread-${n}`,
    title: "tokens expiring during auth migration",
    text: "existing tokens keep expiring after the migration rollback",
    tags: ["auth"],
    author: "op",
    flair: null,
    opReplies: [],
    ageHours: 2,
    evidence: [passage()],
    ...overrides,
  };
}

function snapshot(
  cases: BriefExperimentCaseInput[],
  workspaceId = DEV,
): BriefExperimentSnapshot {
  return {
    workspaceId,
    snapshotId: "synthetic-snapshot-1",
    // Exemplars are saved at the real time, and must predate the snapshot.
    capturedAt: "2099-12-31T00:00:00.000Z",
    cases,
  };
}

function config(
  overrides: Partial<BriefExperimentConfigInput> = {},
): BriefExperimentConfigInput {
  return {
    seed: 7,
    model: "offline-synthetic",
    generation: { temperature: 0, maxOutputTokens: 256 },
    promptBudgetChars: 2200,
    exemplarK: 2,
    liftTargetPp: 10,
    minScoredPairs: 2,
    ...overrides,
  };
}

type PreferredInput = Extract<SaveExemplarInput, { judgment: "preferred" }>;

function exemplarFields(threadId: string, permalinkId = threadId): PreferredInput {
  return {
    source: {
      community: "r/SaaS",
      threadId,
      permalink: `https://reddit.com/r/SaaS/comments/${permalinkId}`,
      postedAt: "2026-05-14T09:30:00.000Z",
    },
    excerpt: "point them to the rollback section for token validity during migration",
    judgment: "preferred",
    why: SENTINELS.staticWhy,
    tags: ["auth"],
    consent: { consentToStore: true, useForLearning: true },
    policyVersion: "reply-policy@3",
    targetStage: "brief",
  };
}

async function saveBaselineExemplar(workspaceId = DEV) {
  const threadId = trainThread("base");
  return memoryExemplarStore.save(workspaceId, {
    ...exemplarFields(threadId),
    approvedDraftDiff: {
      draftId: "draft-1",
      diff: SENTINELS.founderDiff,
    },
  });
}

const judge: SemanticJudge = {
  async judge(input: JudgeInput): Promise<JudgeResult> {
    const passageId = input.claim.citationIds[0];
    return {
      relation: "supports",
      passageId: passageId ?? "p1",
      quote: "Acme CLI supports Windows 11",
    };
  },
};

function makeRunner(options: {
  draft?: (input: BriefRunnerInput) => string;
  costUsd?: number;
  latencyMs?: number;
} = {}): { runner: BriefRunner; calls: BriefRunnerInput[] } {
  const calls: BriefRunnerInput[] = [];
  const runner: BriefRunner = async (input) => {
    calls.push(structuredClone(input));
    return {
      draftText:
        options.draft?.(input) ?? "Acme CLI supports Windows 11 [p1].",
      costUsd: options.costUsd ?? 0.02,
      latencyMs: options.latencyMs ?? 15,
    };
  };
  return { runner, calls };
}

function labelFor(
  order: string[],
  arm: "A" | "B" | "C",
): BlindLabel {
  const index = order.indexOf(arm);
  if (index < 0) throw new Error(`arm ${arm} not in order`);
  return BLIND_LABELS[index]!;
}

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  resetExemplarMemoryStore();
  resetBriefExperimentMemoryStore();
});

describe("brief experiment harness — replayable scoped runner and arms", () => {
  it("runs three constant-budget arms through the real verifyBrief path with distinct config version", async () => {
    await saveBaselineExemplar();
    const { runner, calls } = makeRunner();
    const harness = getBriefExperimentHarness();
    const run = await harness.start({
      workspaceId: DEV,
      snapshot: snapshot([caseInput(1), caseInput(2)]),
      config: config(),
      runner,
      semanticJudge: judge,
      now: NOW,
    });

    expect(run.experimentVersion).toBe(BRIEF_EXPERIMENT_VERSION);
    expect(run.experimentVersion).not.toBe("promotion-contract");
    expect(run.configVersion).toBe(1);
    expect(run.config.liftTargetPp).toBe(10);
    expect(run.config.model).toBe("offline-synthetic");
    expect(run.config.generation).toEqual({ temperature: 0, maxOutputTokens: 256 });
    expect(run.config.promptBudgetChars).toBe(2200);
    expect(run.config.exemplarK).toBe(2);
    expect(calls).toHaveLength(6);

    const byArm = Object.fromEntries(
      ["A", "B", "C"].map((arm) => [arm, calls.filter((c) => c.arm === arm)]),
    ) as Record<"A" | "B" | "C", BriefRunnerInput[]>;
    for (const input of calls) {
      expect(input.prompt.length).toBeLessThanOrEqual(2200);
      expect(input.promptBudgetChars).toBe(2200);
      expect(input.model).toBe("offline-synthetic");
      expect(input.generation).toEqual({ temperature: 0, maxOutputTokens: 256 });
      expect(input.experimentVersion).toBe(BRIEF_EXPERIMENT_VERSION);
      expect(input.evidence.every((p) => p.workspaceId === DEV)).toBe(true);
      expect(input.contrasts.length).toBeLessThanOrEqual(2);
    }
    for (const input of byArm.A) {
      expect(input.prompt).toContain(SENTINELS.staticWhy);
      expect(input.prompt).not.toContain(SENTINELS.founderDiff);
      expect(input.gate).toBeNull();
    }
    for (const input of byArm.B) {
      expect(input.prompt).toContain(SENTINELS.staticWhy);
      expect(input.prompt).not.toContain(SENTINELS.founderDiff);
      expect(input.gate).not.toBeNull();
    }
    for (const input of byArm.C) {
      expect(input.prompt).toContain(SENTINELS.founderDiff);
      expect(input.prompt).not.toContain(SENTINELS.staticWhy);
      expect(input.gate).not.toBeNull();
    }

    for (const caseId of ["case-1", "case-2"]) {
      const candidates = run.candidates[caseId]!;
      expect(candidates.map((c) => c.arm).sort()).toEqual(["A", "B", "C"]);
      for (const candidate of candidates) {
        expect(candidate.status).toBe("brief");
        expect(candidate.draftText).toBe("Acme CLI supports Windows 11 [p1].");
        expect(candidate.verification?.draftHash).toMatch(/^[0-9a-f]{64}$/);
        expect(candidate.verification?.policy.decision).toBe("show_receipts");
        expect(candidate.promptChars).toBeLessThanOrEqual(2200);
      }
    }

    const summary = await harness.summary(DEV, run.id);
    expect(summary.denominators).toEqual({
      totalCases: 2,
      eligibleCases: 2,
      excludedCases: 0,
      matchedEligibleCases: 2,
      scoredPairs: 0,
    });
    expect(summary.abstentions.gateEvaluated).toBe(2);
    expect(summary.abstentions.gateSkipped).toBe(0);
    expect(summary.abstentions.gateErrors).toBe(0);
    expect(summary.arms.A.briefs).toBe(2);
    expect(summary.arms.B.briefs).toBe(2);
    expect(summary.arms.C.briefs).toBe(2);
    expect(summary.arms.A.costUsd).toBeCloseTo(0.04);
    expect(summary.arms.B.latencyMs).toBe(15);
    expect(summary.gate.ok).toBe(false);
    expect(summary.gate.reasons).toContain("not_approved");
    expect(summary.gate.reasons).toContain("incomplete_scoring");
    expect(summary.gate.reasons).toContain("insufficient_evidence");
  });

  it("keeps prompts/contrasts compact at k<=2 and never uses excluded, holdout, opt-out, gate-stage or foreign workspace exemplars", async () => {
    const trainThreads = Array.from({ length: 5 }, (_, i) => trainThread(`many${i}`));
    const savedIds: string[] = [];
    for (const threadId of trainThreads) {
      const saved = await memoryExemplarStore.save(DEV, {
        ...exemplarFields(threadId),
        approvedDraftDiff: { draftId: "d1", diff: SENTINELS.founderDiff },
      });
      savedIds.push(saved.id);
    }
    const holdout = await memoryExemplarStore.save(DEV, {
      ...exemplarFields(holdoutThread("h")),
      why: SENTINELS.holdout,
    });
    const excluded = await memoryExemplarStore.save(DEV, {
      ...exemplarFields(trainThread("excluded")),
      why: SENTINELS.excluded,
    });
    await memoryExemplarStore.exclude(DEV, excluded.id);
    await memoryExemplarStore.save(DEV, {
      ...exemplarFields(trainThread("optout")),
      why: SENTINELS.optOut,
      consent: { consentToStore: true, useForLearning: false },
    });
    await memoryExemplarStore.save(OTHER, {
      ...exemplarFields(trainThread("foreign")),
      why: SENTINELS.foreign,
    });
    await memoryExemplarStore.save(DEV, {
      ...exemplarFields(trainThread("gatestage")),
      why: SENTINELS.gateStage,
      targetStage: "gate",
      skipReason: "already-answered",
    });

    const { runner, calls } = makeRunner();
    const harness = getBriefExperimentHarness();
    const run = await harness.start({
      workspaceId: DEV,
      snapshot: snapshot([
        caseInput(1, {
          evidence: [
            passage(),
            passage(SENTINELS.foreignEvidence, {
              passageId: "foreign-p",
              workspaceId: OTHER,
            }),
          ],
        }),
      ]),
      config: config(),
      runner,
      semanticJudge: judge,
      now: NOW,
    });

    expect(calls).toHaveLength(3);
    for (const input of calls) {
      expect(input.contrasts.length).toBeLessThanOrEqual(2);
      expect(input.contrasts.length).toBe(2);
      expect(input.contrasts.every((c) => savedIds.includes(c.exemplarId))).toBe(true);
      expect(input.evidence.map((p) => p.passageId)).toEqual(["p1"]);
      const serialized = JSON.stringify(input);
      expect(serialized).not.toContain(SENTINELS.holdout);
      expect(serialized).not.toContain(SENTINELS.excluded);
      expect(serialized).not.toContain(SENTINELS.optOut);
      expect(serialized).not.toContain(SENTINELS.foreign);
      expect(serialized).not.toContain(SENTINELS.gateStage);
      expect(serialized).not.toContain(SENTINELS.foreignEvidence);
    }
    expect(run.exemplarSnapshots.map((s) => s.id)).not.toContain(holdout.id);
    expect(run.exclusions.foreignEvidencePassages).toBe(1);
    expect(run.exemplarSnapshots.every((s) => s.split === "train" && s.eligible)).toBe(true);
  });

  it("replays deterministically with the same seed/config and isolates workspaces", async () => {
    await saveBaselineExemplar();
    const cases = [caseInput(1), caseInput(2), caseInput(3)];
    const first = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot(cases),
      config: config({ seed: 9 }),
      runner: makeRunner().runner,
      semanticJudge: judge,
      now: NOW,
    });
    const replay = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot(cases),
      config: config({ seed: 9 }),
      runner: makeRunner().runner,
      semanticJudge: judge,
      now: NOW,
    });
    expect(replay.id).not.toBe(first.id);
    expect(replay.orders).toEqual(first.orders);
    expect(
      Object.fromEntries(
        Object.entries(replay.candidates).map(([k, v]) => [
          k,
          v.map((c) => [c.arm, c.prompt, c.draftText, c.contrasts]),
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(first.candidates).map(([k, v]) => [
          k,
          v.map((c) => [c.arm, c.prompt, c.draftText, c.contrasts]),
        ]),
      ),
    );

    expect(await memoryBriefExperimentHarness.getRun(OTHER, first.id)).toBeNull();
    expect(await memoryBriefExperimentHarness.listRuns(OTHER)).toEqual([]);
    await expect(
      memoryBriefExperimentHarness.blindCards(OTHER, first.id, "case-1"),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      memoryBriefExperimentHarness.start({
        workspaceId: DEV,
        snapshot: snapshot(cases, OTHER),
        runner: makeRunner().runner,
      }),
    ).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("brief experiment harness — gate and abstentions", () => {
  it("runs the gate on every eligible case and never generates HN comments", async () => {
    await saveBaselineExemplar();
    const { runner, calls } = makeRunner();
    const run = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot([
        caseInput(1, { flair: "solved" }),
        caseInput(2),
        caseInput(3, { platform: "hn", community: "hacker-news" }),
      ]),
      config: config(),
      runner,
      semanticJudge: judge,
      now: NOW,
    });

    // HN is excluded; case-1 gate-skips B/C so only A calls the runner there;
    // case-2 surfaces all three arms.
    expect(Object.keys(run.gateResults).sort()).toEqual(["case-1", "case-2"]);
    expect(calls.filter((c) => c.case.caseId === "case-3")).toHaveLength(0);
    expect(calls.filter((c) => c.case.caseId === "case-1").map((c) => c.arm)).toEqual([
      "A",
    ]);
    expect(calls.filter((c) => c.case.caseId === "case-2")).toHaveLength(3);

    const summary = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(summary.denominators.totalCases).toBe(3);
    expect(summary.denominators.eligibleCases).toBe(2);
    expect(summary.denominators.excludedCases).toBe(1);
    expect(summary.exclusions.cases).toEqual({ hn_research_only: 1 });
    expect(summary.abstentions.gateEvaluated).toBe(2);
    expect(summary.abstentions.gateSkipped).toBe(1);
    expect(summary.abstentions.gateSkipReasons).toEqual({ "already-answered": 1 });
    expect(summary.abstentions.total).toEqual({ A: 0, B: 1, C: 1 });
    expect(summary.aVsB.gateSkipped).toBe(1);
    expect(summary.aVsB.aBriefs).toBe(2);
    expect(summary.aVsB.bBriefs).toBe(1);
    expect(summary.aVsB.bothBriefed).toBe(1);
    expect(summary.denominators.matchedEligibleCases).toBe(1);
  });

  it("reports fail-open gate errors in A/B diagnostics and counts missing-evidence receipt abstentions", async () => {
    await saveBaselineExemplar();
    const { runner } = makeRunner();
    const run = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot([caseInput(1)]),
      config: config(),
      runner,
      semanticJudge: judge,
      gateJudge: async () => {
        throw new Error("synthetic gate failure");
      },
      now: NOW,
    });
    const summary = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(summary.abstentions.gateErrors).toBe(1);
    expect(summary.aVsB.gateErrors).toBe(1);
    expect(summary.gate.reasons).not.toContain("gate_error");
    // Fail-open: B/C still generated and remained matched.
    expect(summary.arms.B.briefs).toBe(1);
    expect(summary.arms.C.briefs).toBe(1);
    expect(summary.denominators.matchedEligibleCases).toBe(1);

    resetBriefExperimentMemoryStore();
    const missing = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot([caseInput(1, { evidence: [] })]),
      config: config(),
      runner,
      semanticJudge: judge,
      now: NOW,
    });
    const missingSummary = await memoryBriefExperimentHarness.summary(DEV, missing.id);
    expect(missingSummary.abstentions.verificationBlocked).toEqual({
      A: 1,
      B: 1,
      C: 1,
    });
    expect(missingSummary.denominators.matchedEligibleCases).toBe(0);
    expect(missingSummary.gate.reasons).toContain("incomplete_scoring");
    expect(missingSummary.gate.reasons).toContain("insufficient_evidence");
  });
});

describe("brief experiment harness — blinded human scores and promotion gate", () => {
  async function setupMatched(count = 4, overrides: Partial<BriefExperimentConfigInput> = {}) {
    await saveBaselineExemplar();
    const cases = Array.from({ length: count }, (_, i) => caseInput(i + 1));
    const { runner, calls } = makeRunner();
    const run = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot(cases),
      config: config({ minScoredPairs: count, ...overrides }),
      runner,
      semanticJudge: judge,
      now: NOW,
    });
    return { run, calls };
  }

  it("randomises blinded cards, keeps the mapping server-side, and allows neither/near-ties", async () => {
    const { run } = await setupMatched(4);
    const orders = Object.values(run.orders).map((o) => o.join(""));
    expect(new Set(orders).size).toBeGreaterThan(1);
    const seedDifferent = await (async () => {
      for (const seed of [8, 9, 10, 11]) {
        const other = await memoryBriefExperimentHarness.start({
          workspaceId: DEV,
          snapshot: snapshot([caseInput(1), caseInput(2)]),
          config: config({ seed }),
          runner: makeRunner().runner,
          semanticJudge: judge,
          now: NOW,
        });
        if (
          ["case-1", "case-2"].some(
            (id) =>
              JSON.stringify(run.orders[id]) !== JSON.stringify(other.orders[id]),
          )
        ) {
          return true;
        }
      }
      return false;
    })();
    expect(seedDifferent).toBe(true);

    const blind = await memoryBriefExperimentHarness.blindCards(DEV, run.id, "case-1");
    expect(blind.cards.map((c) => c.label)).toEqual(["A", "B", "C"]);
    const order = run.orders["case-1"]!;
    blind.cards.forEach((card, i) => {
      const candidate = run.candidates["case-1"]!.find((c) => c.arm === order[i])!;
      expect(card.text).toBe(candidate.draftText);
    });
    const serialized = JSON.stringify(blind).toLowerCase();
    expect(serialized).not.toContain("arm");
    expect(serialized).not.toContain("\"order\"");

    // Score three matched cases preferring C, one "neither" + near tie.
    let updated = run;
    for (const caseId of ["case-1", "case-2", "case-3", "case-4"]) {
      const cLabel = labelFor(run.orders[caseId]!, "C");
      const near = caseId === "case-4";
      updated = await memoryBriefExperimentHarness.score(DEV, run.id, {
        caseId,
        preferred: near ? "neither" : cLabel,
        nearTie: near,
        editBurden: near ? 0 : 2,
        actor: "human-reviewer",
      });
    }
    expect(updated.status).toBe("complete");
    const summary = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(summary.denominators.scoredPairs).toBe(4);
    expect(summary.paired.nearTies).toBe(1);
    expect(summary.paired.candidatePreferences).toBe(3);
    expect(summary.paired.baselinePreferences).toBe(0);
    expect(summary.paired.liftPp).toBe(75);
    expect(summary.paired.uncertainty.wins).toBe(3);
    expect(summary.paired.uncertainty.ties).toBe(1);
    expect(summary.paired.uncertainty.standardErrorPp).toBeGreaterThan(0);
    expect(summary.editBurden).toEqual({ scored: 4, total: 6, mean: 1.5 });
    expect(summary.arms.C.editBurdenTotal).toBe(6);
    expect(summary.gate.ok).toBe(false);
    expect(summary.gate.reasons).toContain("not_approved");

    // Idempotent identical re-score; conflicting re-score fails closed.
    await memoryBriefExperimentHarness.score(DEV, run.id, {
      caseId: "case-4",
      preferred: "neither",
      nearTie: true,
      editBurden: 0,
      actor: "human-reviewer",
    });
    await expect(
      memoryBriefExperimentHarness.score(DEV, run.id, {
        caseId: "case-4",
        preferred: "neither",
        nearTie: false,
        editBurden: 0,
        actor: "human-reviewer",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("requires human approval, +10pp lift, enough scored pairs and complete scoring", async () => {
    const { run } = await setupMatched(4);
    const cLabelFor = (caseId: string) => labelFor(run.orders[caseId]!, "C");
    for (const caseId of ["case-1", "case-2"]) {
      await memoryBriefExperimentHarness.score(DEV, run.id, {
        caseId,
        preferred: cLabelFor(caseId),
        actor: "human-reviewer",
      });
    }
    const partial = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(partial.denominators.scoredPairs).toBe(2);
    expect(partial.status).toBe("open");
    expect(partial.gate.reasons).toContain("incomplete_scoring");
    expect(partial.gate.reasons).toContain("insufficient_evidence");
    expect(partial.gate.reasons).toContain("not_approved");

    for (const caseId of ["case-3", "case-4"]) {
      await memoryBriefExperimentHarness.score(DEV, run.id, {
        caseId,
        preferred: cLabelFor(caseId),
        actor: "human-reviewer",
      });
    }
    const unapproved = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(unapproved.paired.liftPp).toBe(100);
    expect(unapproved.gate.ok).toBe(false);
    expect(unapproved.gate.reasons).toEqual(["not_approved"]);

    const approved = await memoryBriefExperimentHarness.decideApproval(
      DEV,
      run.id,
      "approve",
      "liam",
    );
    expect(approved.approval.status).toBe("approved");
    const passed = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(passed.gate.ok).toBe(true);
    expect(passed.gate.reasons).toEqual([]);
    expect(passed.gate.experimentVersion).toBe(BRIEF_EXPERIMENT_VERSION);
    expect(passed.gate.liftTargetPp).toBe(10);
  });

  it("blocks promotion on lift below target, critical citation/policy regressions and insufficient evidence", async () => {
    const { run } = await setupMatched(4);
    // All neither -> 0pp lift, below the preserved +10pp gate.
    for (const caseId of ["case-1", "case-2", "case-3", "case-4"]) {
      await memoryBriefExperimentHarness.score(DEV, run.id, {
        caseId,
        preferred: "neither",
        actor: "human-reviewer",
      });
    }
    await memoryBriefExperimentHarness.decideApproval(DEV, run.id, "approve", "liam");
    const flat = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(flat.paired.liftPp).toBe(0);
    expect(flat.gate.reasons).toContain("lift_below_target");

    // Critical citation regression on C relative to B blocks promotion.
    resetBriefExperimentMemoryStore();
    resetExemplarMemoryStore();
    const citation = await setupMatched(4);
    for (const caseId of ["case-1", "case-2", "case-3", "case-4"]) {
      const cLabel = labelFor(citation.run.orders[caseId]!, "C");
      await memoryBriefExperimentHarness.score(DEV, citation.run.id, {
        caseId,
        preferred: cLabel,
        criticalCitation: caseId === "case-1" ? [cLabel] : [],
        actor: "human-reviewer",
      });
    }
    await memoryBriefExperimentHarness.decideApproval(DEV, citation.run.id, "approve", "liam");
    const citationSummary = await memoryBriefExperimentHarness.summary(DEV, citation.run.id);
    expect(citationSummary.arms.C.criticalCitationRegressions).toBe(1);
    expect(citationSummary.gate.reasons).toContain("critical_citation_regression");

    resetBriefExperimentMemoryStore();
    resetExemplarMemoryStore();
    const policy = await setupMatched(4);
    for (const caseId of ["case-1", "case-2", "case-3", "case-4"]) {
      const cLabel = labelFor(policy.run.orders[caseId]!, "C");
      await memoryBriefExperimentHarness.score(DEV, policy.run.id, {
        caseId,
        preferred: cLabel,
        criticalPolicy: caseId === "case-2" ? [cLabel] : [],
        actor: "human-reviewer",
      });
    }
    await memoryBriefExperimentHarness.decideApproval(DEV, policy.run.id, "approve", "liam");
    const policySummary = await memoryBriefExperimentHarness.summary(DEV, policy.run.id);
    expect(policySummary.arms.C.criticalPolicyRegressions).toBe(1);
    expect(policySummary.gate.reasons).toContain("critical_policy_regression");

    resetBriefExperimentMemoryStore();
    resetExemplarMemoryStore();
    const small = await setupMatched(4, { minScoredPairs: 5 });
    for (const caseId of ["case-1", "case-2", "case-3", "case-4"]) {
      await memoryBriefExperimentHarness.score(DEV, small.run.id, {
        caseId,
        preferred: labelFor(small.run.orders[caseId]!, "C"),
        actor: "human-reviewer",
      });
    }
    await memoryBriefExperimentHarness.decideApproval(DEV, small.run.id, "approve", "liam");
    const smallSummary = await memoryBriefExperimentHarness.summary(DEV, small.run.id);
    expect(smallSummary.gate.reasons).toContain("insufficient_evidence");
  });

  it("blocks promotion when C's draft fails receipt verification while B passes", async () => {
    await saveBaselineExemplar();
    const { runner } = makeRunner({
      draft: (input) =>
        input.arm === "C"
          ? "Acme CLI supports Linux [p99]."
          : "Acme CLI supports Windows 11 [p1].",
    });
    const run = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot([caseInput(1), caseInput(2)]),
      config: config({ minScoredPairs: 1 }),
      runner,
      semanticJudge: judge,
      now: NOW,
    });
    const summary = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(summary.arms.B.briefs).toBe(2);
    expect(summary.arms.C.briefs).toBe(0);
    expect(summary.arms.C.automatedCitationRegressions).toBe(2);
    expect(summary.arms.C.criticalCitationRegressions).toBe(2);
    expect(summary.gate.reasons).toContain("critical_citation_regression");
    expect(summary.denominators.matchedEligibleCases).toBe(0);
  });
});

describe("brief experiment harness — stale edits, exclusions and holdout safety", () => {
  it("invalidates cards/results on exclusion and detects a modified exemplar; restore replays", async () => {
    const exemplar = await saveBaselineExemplar();
    const run = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot([caseInput(1), caseInput(2)]),
      config: config(),
      runner: makeRunner().runner,
      semanticJudge: judge,
      now: NOW,
    });
    await expect(
      memoryBriefExperimentHarness.blindCards(DEV, run.id, "case-1"),
    ).resolves.toBeTruthy();

    await memoryExemplarStore.exclude(DEV, exemplar.id);
    await expect(
      memoryBriefExperimentHarness.blindCards(DEV, run.id, "case-1"),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      memoryBriefExperimentHarness.score(DEV, run.id, {
        caseId: "case-1",
        preferred: "neither",
        actor: "human-reviewer",
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    const excludedSummary = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(excludedSummary.integrity.staleExemplar).toBe(true);
    expect(excludedSummary.gate.reasons).toContain("stale_exemplar");

    // Restoring the exact saved exemplar replays cleanly (same fingerprint).
    await memoryExemplarStore.restore(DEV, exemplar.id);
    await expect(
      memoryBriefExperimentHarness.blindCards(DEV, run.id, "case-1"),
    ).resolves.toBeTruthy();
    const restoredSummary = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(restoredSummary.integrity.staleExemplar).toBe(false);

    // Simulate a stale edit to the exemplar content after the run snapshot.
    const originalList = memoryExemplarStore.list;
    const originalFingerprint = exemplarFingerprint(exemplar);
    try {
      memoryExemplarStore.list = async (workspaceId: string) => {
        const views = await originalList.call(memoryExemplarStore, workspaceId);
        return views.map((view) =>
          view.id === exemplar.id
            ? {
                ...view,
                approvedDraftDiff: { draftId: "draft-2", diff: "STALE-EDIT" },
              }
            : view,
        );
      };
      const staleSummary = await memoryBriefExperimentHarness.summary(DEV, run.id);
      expect(staleSummary.integrity.staleExemplar).toBe(true);
      expect(staleSummary.gate.reasons).toContain("stale_exemplar");
      const edited = {
        ...exemplar,
        approvedDraftDiff: { draftId: "draft-2", diff: "STALE-EDIT" },
      };
      expect(exemplarFingerprint(edited)).not.toBe(originalFingerprint);
    } finally {
      memoryExemplarStore.list = originalList;
    }
  });

  it("never uses holdout exemplars and keeps deletion replay clean", async () => {
    const train = await saveBaselineExemplar();
    const holdout = await memoryExemplarStore.save(DEV, {
      ...exemplarFields(holdoutThread("leak")),
      why: SENTINELS.holdout,
      approvedDraftDiff: { draftId: "h", diff: `${SENTINELS.holdout}-diff` },
    });
    const { runner, calls } = makeRunner();
    const run = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot([caseInput(1)]),
      config: config(),
      runner,
      semanticJudge: judge,
      now: NOW,
    });
    const serialized = JSON.stringify({ calls, run });
    expect(serialized).not.toContain(SENTINELS.holdout);
    expect(run.exemplarSnapshots.map((s) => s.id)).toContain(train.id);
    expect(run.exemplarSnapshots.map((s) => s.id)).not.toContain(holdout.id);

    await memoryExemplarStore.delete(DEV, train.id);
    const afterDelete = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot([caseInput(1)]),
      config: config(),
      runner,
      semanticJudge: judge,
      now: NOW,
    });
    expect(JSON.stringify(afterDelete.candidates)).not.toContain(SENTINELS.staticWhy);
    expect(JSON.stringify(afterDelete.candidates)).not.toContain(SENTINELS.founderDiff);
    expect(JSON.stringify(afterDelete.candidates)).not.toContain(SENTINELS.holdout);
  });

  it("promotion gate function explicitly blocks holdout leakage and stale exemplars", () => {
    const base = {
      approved: true,
      totalMatched: 4,
      scoredPairs: 4,
      minScoredPairs: 4,
      criticalCitationRegressions: 0,
      criticalPolicyRegressions: 0,
      liftPp: 50,
      liftTargetPp: 10,
      holdoutLeakage: false,
      staleExemplar: false,
    };
    expect(briefExperimentPromotionGate(base).ok).toBe(true);
    expect(briefExperimentPromotionGate({ ...base, holdoutLeakage: true })).toMatchObject({
      ok: false,
    });
    expect(
      briefExperimentPromotionGate({ ...base, holdoutLeakage: true }).reasons,
    ).toContain("holdout_leakage");
    expect(
      briefExperimentPromotionGate({ ...base, staleExemplar: true }).reasons,
    ).toContain("stale_exemplar");

    // Integration detection: if a referenced exemplar later reads as holdout,
    // the run flags holdout leakage and blocks promotion.
    return (async () => {
      const exemplar = await saveBaselineExemplar();
      const run = await memoryBriefExperimentHarness.start({
        workspaceId: DEV,
        snapshot: snapshot([caseInput(1)]),
        config: config({ minScoredPairs: 1 }),
        runner: makeRunner().runner,
        semanticJudge: judge,
        now: NOW,
      });
      const originalList = memoryExemplarStore.list;
      try {
        memoryExemplarStore.list = async (workspaceId: string) => {
          const views = await originalList.call(memoryExemplarStore, workspaceId);
          return views.map((view) =>
            view.id === exemplar.id ? { ...view, split: "holdout" as const } : view,
          );
        };
        const summary = await memoryBriefExperimentHarness.summary(DEV, run.id);
        expect(summary.integrity.holdoutLeakage).toBe(true);
        expect(summary.gate.reasons).toContain("holdout_leakage");
      } finally {
        memoryExemplarStore.list = originalList;
      }
    })();
  });
});

describe("diagnostic Clef 2 pairwise replay (never substitutes for human approval)", () => {
  it("reverses positions, flags disagreements, and does not mutate scores or approval", async () => {
    await saveBaselineExemplar();
    const { runner } = makeRunner({
      draft: (input) =>
        `Draft ${input.contrasts[0]?.text ?? "none"} for ${input.case.caseId} [p1]: Acme CLI supports Windows 11.`,
    });
    const run = await memoryBriefExperimentHarness.start({
      workspaceId: DEV,
      snapshot: snapshot([caseInput(1), caseInput(2)]),
      config: config({ minScoredPairs: 2 }),
      runner,
      semanticJudge: judge,
      now: NOW,
    });

    const firstPosition = await memoryBriefExperimentHarness.clef2Replay(
      DEV,
      run.id,
      () => "first",
    );
    expect(firstPosition.compared).toBe(2);
    expect(firstPosition.disagreements).toBe(2);
    for (const result of firstPosition.results) {
      expect(result.disagreement).toBe(true);
      expect(result.forward.order).toEqual(["B", "C"]);
      expect(result.reversed.order).toEqual(["C", "B"]);
      expect(result.forward.winner).toBe("B");
      expect(result.reversed.winner).toBe("C");
    }

    const contentBased = await memoryBriefExperimentHarness.clef2Replay(
      DEV,
      run.id,
      ({ first, second }) => {
        if (first.includes(SENTINELS.founderDiff)) return "first";
        if (second.includes(SENTINELS.founderDiff)) return "second";
        return "tie";
      },
    );
    expect(contentBased.compared).toBe(2);
    expect(contentBased.agreements).toBe(2);
    expect(contentBased.disagreements).toBe(0);
    for (const result of contentBased.results) {
      expect(result.agreed).toBe(true);
      expect(result.forward.winner).toBe("C");
      expect(result.reversed.winner).toBe("C");
    }

    const single = await replayPairwiseClef2({
      caseId: "case-1",
      leftArm: "B",
      rightArm: "C",
      leftText: "left",
      rightText: "right",
      compare: ({ first, second }) => (first === second ? "tie" : "second"),
    });
    expect(single.disagreement).toBe(true);

    // Automated votes leave human scores and approval untouched.
    const after = await memoryBriefExperimentHarness.summary(DEV, run.id);
    expect(after.denominators.scoredPairs).toBe(0);
    expect(after.approval.status).toBe("pending");
    expect(after.paired.liftPp).toBe(0);
    expect(after.gate.ok).toBe(false);
    expect(after.gate.reasons).toContain("not_approved");
    expect(after.gate.reasons).toContain("incomplete_scoring");
    expect((await memoryBriefExperimentHarness.getRun(DEV, run.id))?.scores).toEqual([]);
  });
});
