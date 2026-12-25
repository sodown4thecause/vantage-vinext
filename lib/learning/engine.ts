import { getExemplarStore } from "@/lib/exemplars/store";
import type { ExemplarView } from "@/lib/exemplars/types";
import { memoryBackend } from "@/lib/workspace/access";

import {
  buildEvalHarness,
  collectPromotionReasons,
  computeEvalSummary,
  freezeHoldoutThreads,
  normalizeProposalInput,
  normalizeScore,
  sameLabels,
  seededArmOrder,
  threadKey,
  validateEvalInput,
} from "./core";
import { neonLearningEngine } from "./neon-store";
import { emitHumanPairwiseAgreements } from "./agreement";
import { preScreenEvalRun, type PairwiseComparator } from "./pairwise";
import { defaultPairwiseComparator } from "./pairwise-runtime";
import {
  BLIND_LABELS,
  LearningError,
  type BlindCard,
  type EvalRun,
  type EvalSummary,
  type ProposeSkillDiffInput,
  type ScoreInput,
  type SkillVersion,
  type ThreadScore,
} from "./types";

export { freezeHoldoutThreads, promotionGate, seededArmOrder, threadKey } from "./core";

/**
 * Reviewed-learning engine (issue #90): in-memory adapter plus shared
 * interface. The Neon adapter lives in ./neon-store and implements the same
 * semantics against migration 0005's tables.
 *
 * Isolation: every method keys state by workspaceId, like lib/exemplars/store.
 * Learning inputs: only #89-eligible (useForLearning, saved, human why)
 * train-split exemplars — holdout is frozen as eval input, never read for
 * learning. Candidates are composed locally (zero model/provider calls, zero
 * cost); promotion needs explicit human approval plus the blind-holdout gate.
 */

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
    input: {
      proposalId: string;
      seed: number;
      liftTargetPp?: number;
      /** Injectable pairwise comparator (tests/offline); default uses Jev when configured. */
      comparator?: PairwiseComparator;
    },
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

export const memoryLearningEngine: LearningEngine = {
  async retrieveLearningExemplars(workspaceId) {
    const eligible = await getExemplarStore().learning(workspaceId);
    return eligible.filter((view) => view.split === "train");
  },

  async propose(workspaceId, input) {
    const { community, kind, diff, rationale, exemplarIds } =
      normalizeProposalInput(input);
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
      kind,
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
    const { seed, liftTargetPp } = validateEvalInput(input);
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
    const harness = buildEvalHarness({ seed, proposal, threads, train });
    const comparator = input.comparator ?? defaultPairwiseComparator(workspaceId);
    const preScreen = comparator
      ? await preScreenEvalRun({
          seed,
          threads,
          candidates: harness.candidates,
          comparator,
        })
      : undefined;
    const run: EvalRun = {
      id: crypto.randomUUID(),
      workspaceId,
      proposalId: proposal.id,
      seed,
      liftTargetPp,
      threads,
      ...harness,
      ...(preScreen ? { preScreen } : {}),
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
    const { preferred, criticalCitation, criticalPolicy } = normalizeScore(input);
    const existing = run.scores.find((s) => threadKey(s.community, s.threadId) === key);
    if (existing) {
      if (
        existing.preferred === preferred &&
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
      preferred,
      criticalCitation,
      criticalPolicy,
      actor: input.actor,
      scoredAt: new Date().toISOString(),
    };
    run.scores.push(score);
    if (run.scores.length === run.threads.length) run.status = "complete";
    await emitHumanPairwiseAgreements({
      workspaceId,
      run,
      community: input.community,
      threadId: input.threadId,
      preferred,
    });
    return run;
  },

  async summary(workspaceId, runId) {
    const rows = workspaceState(workspaceId);
    const run = findRun(rows, runId);
    const proposal = findVersion(rows, run.proposalId);
    return computeEvalSummary(run, proposal);
  },

  async promote(workspaceId, proposalId, actor) {
    const rows = workspaceState(workspaceId);
    const proposal = findVersion(rows, proposalId);
    if (proposal.status === "promoted") return proposal; // idempotent re-promote
    const latest = rows.runs.find((r) => r.proposalId === proposal.id);
    const summary = latest ? computeEvalSummary(latest, proposal) : null;
    const reasons = collectPromotionReasons(proposal.status, summary);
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

export function getLearningEngine(): LearningEngine {
  if (memoryBackend()) return memoryLearningEngine;
  return neonLearningEngine;
}
