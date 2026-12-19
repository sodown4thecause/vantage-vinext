import { getExemplarStore } from "@/lib/exemplars/store";
import type { ExemplarView } from "@/lib/exemplars/types";
import { memoryBackend } from "@/lib/workspace/access";

import {
  BLIND_LABELS,
  DEFAULT_LIFT_TARGET_PP,
  EVAL_ARMS,
  LearningError,
  SKILL_DIFF_KINDS,
  type ArmSummary,
  type BlindCard,
  type BlindLabel,
  type EvalArm,
  type EvalRun,
  type EvalSummary,
  type FrozenHoldoutThread,
  type GateReason,
  type PromotionGateResult,
  type ProposeSkillDiffInput,
  type ScoreInput,
  type SkillVersion,
  type SkillVersionStatus,
  type ThreadScore,
} from "./types";

/**
 * Offline reviewed-learning engine (issue #90).
 *
 * Isolation: every method keys state by workspaceId, like lib/exemplars/store.
 * Learning inputs: only #89-eligible (useForLearning, saved, human why)
 * train-split exemplars — holdout is frozen as eval input, never read for
 * learning. Candidates are composed locally (zero model/provider calls, zero
 * cost); promotion needs explicit human approval plus the blind-holdout gate.
 *
 * shortcut: in-memory Map. Migration 0005 (drizzle/0005_learning.sql) is
 * approved and journaled, but the engine has no Neon implementation yet;
 * port it like lib/workspace/neon-backend.ts.
 */

/**
 * JSONB-safe key for candidates/orders: PostgreSQL rejects NUL in JSONB, so
 * the pair is encoded as a JSON array literal — injective for any strings.
 */
export function threadKey(community: string, threadId: string): string {
  return JSON.stringify([community, threadId]);
}

/** FNV-1a, same family as splitForThread: stable across runs and machines. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeded Fisher–Yates over the three arms: blind position, replayable. */
export function seededArmOrder(seed: number, community: string, threadId: string): EvalArm[] {
  const rand = mulberry32((seed ^ fnv1a(threadKey(community, threadId))) >>> 0);
  const arms: EvalArm[] = [...EVAL_ARMS];
  for (let i = arms.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [arms[i], arms[j]] = [arms[j]!, arms[i]!];
  }
  return arms;
}

/**
 * Freeze the holdout universe: saved holdout exemplars, one row per thread.
 * Named fields only — engagement/popularity, excerpt and why never enter the
 * harness (#89 policy: popularity is never a quality label).
 */
export function freezeHoldoutThreads(views: ExemplarView[]): FrozenHoldoutThread[] {
  const seen = new Set<string>();
  const frozen: FrozenHoldoutThread[] = [];
  for (const view of views) {
    if (view.status !== "saved" || view.split !== "holdout") continue;
    const key = threadKey(view.source.community, view.source.threadId);
    if (seen.has(key)) continue;
    seen.add(key);
    frozen.push({
      community: view.source.community,
      threadId: view.source.threadId,
      permalink: view.source.permalink,
    });
  }
  return frozen;
}

/**
 * The hard promotion gate, pure. A critical regression is a thread where the
 * arm is critically flagged and the baseline is NOT flagged in the same
 * category: pre-existing baseline issues are not regressions.
 */
export function promotionGate(input: {
  status: SkillVersionStatus;
  denominators: { totalThreads: number; scoredThreads: number };
  criticalCitationRegressions: number;
  criticalPolicyRegressions: number;
  liftPp: number;
  liftTargetPp: number;
}): PromotionGateResult {
  const reasons: GateReason[] = [];
  if (input.status !== "approved" && input.status !== "promoted") reasons.push("not_approved");
  if (
    input.denominators.totalThreads === 0 ||
    input.denominators.scoredThreads < input.denominators.totalThreads
  ) {
    reasons.push("incomplete_scoring");
  }
  if (input.criticalCitationRegressions > 0) reasons.push("critical_citation_regression");
  if (input.criticalPolicyRegressions > 0) reasons.push("critical_policy_regression");
  if (input.liftPp < input.liftTargetPp) reasons.push("lift_below_target");
  return { ok: reasons.length === 0, reasons };
}

/** Fixed neutral preamble: identical across arms so cards never self-identify. */
function baselineText(community: string, threadId: string): string {
  return `Reply for ${community}/${threadId}: check the original post date, cite primary sources, and abstain when evidence is missing.`;
}

/**
 * Deterministic local composition — no network, no model, zero spend. Arms
 * differ only in the guidance they append; no arm-naming labels (blinded).
 */
function candidateFor(
  arm: EvalArm,
  thread: FrozenHoldoutThread,
  trainExemplars: ExemplarView[],
  proposal: SkillVersion,
) {
  const started = performance.now();
  let text = baselineText(thread.community, thread.threadId);
  if (arm === "exemplar_retrieval") {
    for (const exemplar of trainExemplars.slice(0, 3)) {
      text += `\n${exemplar.why}`;
    }
  } else if (arm === "proposed_skill") {
    text += `\n${proposal.diff}`;
  }
  return { arm, text, costUsd: 0, latencyMs: performance.now() - started };
}

export interface LearningEngine {
  /** #89 gate + train split only; holdout is never a learning input. */
  retrieveLearningExemplars(workspaceId: string): Promise<ExemplarView[]>;
  propose(workspaceId: string, input: ProposeSkillDiffInput): Promise<SkillVersion>;
  listProposals(workspaceId: string): Promise<SkillVersion[]>;
  getProposal(workspaceId: string, id: string): Promise<SkillVersion | null>;
  decide(
    workspaceId: string,
    id: string,
    decision: "approve" | "reject",
    actor: string,
  ): Promise<SkillVersion>;
  startEval(
    workspaceId: string,
    input: { proposalId: string; seed: number; liftTargetPp?: number },
  ): Promise<EvalRun>;
  getEval(workspaceId: string, id: string): Promise<EvalRun | null>;
  blindCards(
    workspaceId: string,
    runId: string,
    community: string,
    threadId: string,
  ): Promise<{ thread: { community: string; threadId: string }; cards: BlindCard[] }>;
  score(workspaceId: string, runId: string, input: ScoreInput): Promise<EvalRun>;
  summary(workspaceId: string, runId: string): Promise<EvalSummary>;
  promote(workspaceId: string, proposalId: string, actor: string): Promise<SkillVersion>;
  rollback(
    workspaceId: string,
    community: string,
    actor: string,
  ): Promise<{ active: SkillVersion | null; rolledBack: SkillVersion }>;
  activeVersion(workspaceId: string, community: string): Promise<SkillVersion | null>;
}

type LearningState = { versions: SkillVersion[]; runs: EvalRun[] };
const state = new Map<string, LearningState>();

export function resetLearningMemoryStore(): void {
  state.clear();
}

function workspaceState(workspaceId: string): LearningState {
  let rows = state.get(workspaceId);
  if (!rows) {
    rows = { versions: [], runs: [] };
    state.set(workspaceId, rows);
  }
  return rows;
}

function findVersion(rows: LearningState, id: string): SkillVersion {
  const version = rows.versions.find((v) => v.id === id);
  if (!version) throw new LearningError("not_found");
  return version;
}

function findRun(rows: LearningState, id: string): EvalRun {
  const run = rows.runs.find((r) => r.id === id);
  if (!run) throw new LearningError("not_found");
  return run;
}

function sameLabels(a: BlindLabel[], b: BlindLabel[]): boolean {
  return a.length === b.length && a.every((label) => b.includes(label));
}

export const memoryLearningEngine: LearningEngine = {
  async retrieveLearningExemplars(workspaceId) {
    const eligible = await getExemplarStore().learning(workspaceId);
    return eligible.filter((view) => view.split === "train");
  },

  async propose(workspaceId, input) {
    const community = input.community?.trim();
    if (!community || community.length > 60) throw new LearningError("invalid", "community");
    if (!SKILL_DIFF_KINDS.includes(input.kind)) throw new LearningError("invalid", "kind");
    const diff = input.diff?.trim();
    if (!diff || diff.length > 2000) throw new LearningError("invalid", "diff");
    const rationale = input.rationale ?? "";
    if (rationale.length > 500) throw new LearningError("invalid", "rationale");
    const exemplarIds = input.exemplarIds;
    if (!Array.isArray(exemplarIds) || exemplarIds.length < 1 || exemplarIds.length > 20) {
      throw new LearningError("invalid", "exemplarIds");
    }
    // Every cited exemplar must pass the live learning gate right now: deleted,
    // excluded, opted-out, holdout, foreign-workspace or foreign-community ids
    // can never justify a diff.
    const eligible = await memoryLearningEngine.retrieveLearningExemplars(workspaceId);
    const eligibleIds = new Set(
      eligible.filter((view) => view.source.community === community).map((view) => view.id),
    );
    if (!exemplarIds.every((id) => eligibleIds.has(id))) {
      throw new LearningError("invalid", "exemplar not eligible for learning");
    }
    const rows = workspaceState(workspaceId);
    const scope = rows.versions.filter((v) => v.community === community);
    let parentVersionId: string | null;
    if (input.baseVersionId) {
      const parent = scope.find((v) => v.id === input.baseVersionId);
      if (!parent) throw new LearningError("invalid", "baseVersionId");
      parentVersionId = parent.id;
    } else {
      parentVersionId = scope.find((v) => v.status === "promoted")?.id ?? null;
    }
    const version = scope.reduce((max, v) => Math.max(max, v.version), 0) + 1;
    const view: SkillVersion = {
      id: crypto.randomUUID(),
      workspaceId,
      community,
      version,
      parentVersionId,
      kind: input.kind,
      diff,
      exemplarIds: [...exemplarIds],
      rationale,
      status: "proposed",
      createdAt: new Date().toISOString(),
      decidedAt: null,
      actor: null,
      promotedAt: null,
      promotedBy: null,
      evalRunId: null,
      rolledBackAt: null,
      rolledBackBy: null,
    };
    rows.versions.unshift(view);
    return view;
  },

  async listProposals(workspaceId) {
    return workspaceState(workspaceId).versions.slice();
  },

  async getProposal(workspaceId, id) {
    return workspaceState(workspaceId).versions.find((v) => v.id === id) ?? null;
  },

  async decide(workspaceId, id, decision, actor) {
    const version = findVersion(workspaceState(workspaceId), id);
    const nextStatus = decision === "approve" ? "approved" : "rejected";
    if (version.status === nextStatus) return version; // idempotent re-decide
    if (version.status !== "proposed") throw new LearningError("conflict");
    version.status = nextStatus;
    version.decidedAt = new Date().toISOString();
    version.actor = actor;
    return version;
  },

  async startEval(workspaceId, input) {
    const rows = workspaceState(workspaceId);
    const proposal = findVersion(rows, input.proposalId);
    if (proposal.status === "rejected") throw new LearningError("conflict");
    if (!Number.isInteger(input.seed)) throw new LearningError("invalid", "seed");
    const liftTargetPp = input.liftTargetPp ?? DEFAULT_LIFT_TARGET_PP;
    if (!Number.isInteger(liftTargetPp) || liftTargetPp < 0 || liftTargetPp > 100) {
      throw new LearningError("invalid", "liftTargetPp");
    }
    // A community-scoped skill is proven on its own community's holdout only,
    // and the retrieval arm draws only that community's reviewed guidance.
    const views = (await getExemplarStore().list(workspaceId)).filter(
      (view) => view.source.community === proposal.community,
    );
    const threads = freezeHoldoutThreads(views);
    if (threads.length === 0) throw new LearningError("invalid", "no holdout threads");
    const train = (await memoryLearningEngine.retrieveLearningExemplars(workspaceId)).filter(
      (view) => view.source.community === proposal.community,
    );
    const candidates: EvalRun["candidates"] = {};
    const orders: EvalRun["orders"] = {};
    for (const thread of threads) {
      const key = threadKey(thread.community, thread.threadId);
      candidates[key] = EVAL_ARMS.map((arm) => candidateFor(arm, thread, train, proposal));
      orders[key] = seededArmOrder(input.seed, thread.community, thread.threadId);
    }
    const run: EvalRun = {
      id: crypto.randomUUID(),
      workspaceId,
      proposalId: proposal.id,
      seed: input.seed,
      liftTargetPp,
      threads,
      candidates,
      orders,
      // Exactly the train exemplars whose why text candidateFor caches in the
      // retrieval arm (same slice); blindCards re-checks them against the gate.
      exemplarIds: train.slice(0, 3).map((view) => view.id),
      scores: [],
      status: "open",
      createdAt: new Date().toISOString(),
    };
    rows.runs.unshift(run);
    return run;
  },

  async getEval(workspaceId, id) {
    return workspaceState(workspaceId).runs.find((r) => r.id === id) ?? null;
  },

  async blindCards(workspaceId, runId, community, threadId) {
    const run = findRun(workspaceState(workspaceId), runId);
    const key = threadKey(community, threadId);
    const thread = run.threads.find((t) => threadKey(t.community, t.threadId) === key);
    if (!thread) throw new LearningError("not_found");
    // Cached guidance must still pass the live learning gate: a deleted,
    // excluded or opted-out train exemplar invalidates the cards that cached
    // its why text, so retracted guidance is never served indefinitely.
    if (run.exemplarIds.length > 0) {
      const live = await memoryLearningEngine.retrieveLearningExemplars(workspaceId);
      const liveIds = new Set(live.map((view) => view.id));
      if (!run.exemplarIds.every((id) => liveIds.has(id))) {
        throw new LearningError("conflict", "referenced exemplar no longer eligible");
      }
    }
    const order = run.orders[key]!;
    const cards: BlindCard[] = order.map((arm, i) => ({
      label: BLIND_LABELS[i]!,
      text: run.candidates[key]!.find((c) => c.arm === arm)!.text,
    }));
    // Arm identity and engagement stay server-side; scorers see labels only.
    return { thread: { community: thread.community, threadId: thread.threadId }, cards };
  },

  async score(workspaceId, runId, input) {
    const run = findRun(workspaceState(workspaceId), runId);
    const key = threadKey(input.community, input.threadId);
    if (!run.threads.some((t) => threadKey(t.community, t.threadId) === key)) {
      throw new LearningError("invalid", "thread not in run");
    }
    if (input.preferred !== "none" && !BLIND_LABELS.includes(input.preferred)) {
      throw new LearningError("invalid", "preferred");
    }
    const criticalCitation = [...new Set(input.criticalCitation ?? [])];
    const criticalPolicy = [...new Set(input.criticalPolicy ?? [])];
    for (const label of [...criticalCitation, ...criticalPolicy]) {
      if (!BLIND_LABELS.includes(label)) throw new LearningError("invalid", "critical label");
    }
    const existing = run.scores.find((s) => threadKey(s.community, s.threadId) === key);
    if (existing) {
      if (
        existing.preferred === input.preferred &&
        sameLabels(existing.criticalCitation, criticalCitation) &&
        sameLabels(existing.criticalPolicy, criticalPolicy)
      ) {
        return run; // idempotent identical re-score
      }
      throw new LearningError("conflict");
    }
    const score: ThreadScore = {
      community: input.community,
      threadId: input.threadId,
      preferred: input.preferred,
      criticalCitation,
      criticalPolicy,
      actor: input.actor,
      scoredAt: new Date().toISOString(),
    };
    run.scores.push(score);
    if (run.scores.length === run.threads.length) run.status = "complete";
    return run;
  },

  async summary(workspaceId, runId) {
    const rows = workspaceState(workspaceId);
    const run = findRun(rows, runId);
    const proposal = findVersion(rows, run.proposalId);
    const totalThreads = run.threads.length;
    const scoredThreads = run.scores.length;
    const arms = {} as Record<EvalArm, ArmSummary>;
    for (const arm of EVAL_ARMS) {
      let preferences = 0;
      let criticalCitationRegressions = 0;
      let criticalPolicyRegressions = 0;
      let costUsd = 0;
      let latencyTotal = 0;
      for (const thread of run.threads) {
        const key = threadKey(thread.community, thread.threadId);
        const order = run.orders[key]!;
        const labelOf = (candidateArm: EvalArm): BlindLabel =>
          BLIND_LABELS[order.indexOf(candidateArm)]!;
        const score = run.scores.find((s) => threadKey(s.community, s.threadId) === key);
        if (score && score.preferred !== "none" && score.preferred === labelOf(arm)) {
          preferences += 1;
        }
        if (score && arm !== "baseline") {
          const baselineLabel = labelOf("baseline");
          const label = labelOf(arm);
          if (
            score.criticalCitation.includes(label) &&
            !score.criticalCitation.includes(baselineLabel)
          ) {
            criticalCitationRegressions += 1;
          }
          if (
            score.criticalPolicy.includes(label) &&
            !score.criticalPolicy.includes(baselineLabel)
          ) {
            criticalPolicyRegressions += 1;
          }
        }
        const candidate = run.candidates[key]!.find((c) => c.arm === arm)!;
        costUsd += candidate.costUsd;
        latencyTotal += candidate.latencyMs;
      }
      arms[arm] = {
        preferences,
        preferenceRate: scoredThreads > 0 ? preferences / scoredThreads : 0,
        criticalCitationRegressions,
        criticalPolicyRegressions,
        costUsd,
        latencyMs: totalThreads > 0 ? latencyTotal / totalThreads : 0,
      };
    }
    // Lift from integer counts: (3/10 - 2/10)*100 is 9.999… in floating point
    // and would wrongly refuse an operator who hit the target exactly.
    const liftPp = {
      exemplar_retrieval:
        scoredThreads > 0
          ? ((arms.exemplar_retrieval.preferences - arms.baseline.preferences) * 100) /
            scoredThreads
          : 0,
      proposed_skill:
        scoredThreads > 0
          ? ((arms.proposed_skill.preferences - arms.baseline.preferences) * 100) /
            scoredThreads
          : 0,
    };
    const gate = promotionGate({
      status: proposal.status,
      denominators: { totalThreads, scoredThreads },
      criticalCitationRegressions: arms.proposed_skill.criticalCitationRegressions,
      criticalPolicyRegressions: arms.proposed_skill.criticalPolicyRegressions,
      liftPp: liftPp.proposed_skill,
      liftTargetPp: run.liftTargetPp,
    });
    return {
      runId: run.id,
      proposalId: run.proposalId,
      status: run.status,
      community: proposal.community,
      seed: run.seed,
      liftTargetPp: run.liftTargetPp,
      denominators: { totalThreads, scoredThreads },
      arms,
      liftPp,
      gate,
    };
  },

  async promote(workspaceId, proposalId, actor) {
    const rows = workspaceState(workspaceId);
    const proposal = findVersion(rows, proposalId);
    if (proposal.status === "promoted") return proposal; // idempotent re-promote
    const latest = rows.runs.find((r) => r.proposalId === proposal.id);
    const reasons: GateReason[] = [];
    if (proposal.status !== "approved") reasons.push("not_approved");
    if (!latest) {
      reasons.push("no_eval");
    } else {
      const summary = await memoryLearningEngine.summary(workspaceId, latest.id);
      reasons.push(...summary.gate.reasons.filter((reason) => reason !== "not_approved"));
    }
    if (reasons.length > 0) {
      throw new LearningError("gate_failed", "promotion gate failed", reasons);
    }
    const prior = rows.versions.find(
      (v) => v.community === proposal.community && v.status === "promoted",
    );
    if (prior) prior.status = "superseded";
    proposal.status = "promoted";
    proposal.promotedAt = new Date().toISOString();
    proposal.promotedBy = actor;
    proposal.evalRunId = latest!.id;
    return proposal;
  },

  async rollback(workspaceId, community, actor) {
    const rows = workspaceState(workspaceId);
    const active = rows.versions.find(
      (v) => v.community === community && v.status === "promoted",
    );
    if (!active) throw new LearningError("conflict", "no active version");
    const parent = active.parentVersionId
      ? (rows.versions.find((v) => v.id === active.parentVersionId) ?? null)
      : null;
    // Only a version that previously passed approval+gates (superseded or
    // rolled_back) may become active again; a rejected/never-gated parent
    // falls back to the fixed baseline instead.
    const restorable =
      parent && (parent.status === "superseded" || parent.status === "rolled_back")
        ? parent
        : null;
    // Instant restore; lineage is kept, not deleted.
    active.status = "rolled_back";
    active.rolledBackAt = new Date().toISOString();
    active.rolledBackBy = actor;
    if (restorable) restorable.status = "promoted";
    return { active: restorable, rolledBack: active };
  },

  async activeVersion(workspaceId, community) {
    return (
      workspaceState(workspaceId).versions.find(
        (v) => v.community === community && v.status === "promoted",
      ) ?? null
    );
  },
};

/**
 * Neon wiring is still outstanding: migration 0005 (drizzle/0005_learning.sql)
 * is approved and journaled, but no Neon engine exists yet. Until it lands a
 * non-memory backend refuses rather than inventing data; routes turn the throw
 * into 500 request_failed.
 */
export function getLearningEngine(): LearningEngine {
  if (memoryBackend()) return memoryLearningEngine;
  throw new Error("Learning engine is not configured: migration 0005 is approved; the Neon store is not implemented yet");
}