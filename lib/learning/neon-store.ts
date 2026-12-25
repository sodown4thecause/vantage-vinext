import { and, asc, desc, eq, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import {
  learningEvalRuns,
  learningEvalScores,
  learningPairwise,
  learningSkillVersions,
  type LearningEvalRun,
  type LearningEvalScore,
  type LearningSkillVersion,
} from "@/lib/db/schema";
import { getExemplarStore } from "@/lib/exemplars/store";

import { emitHumanPairwiseAgreements } from "./agreement";
import type { LearningEngine } from "./engine";
import {
  preScreenEvalRun,
  type PairwisePreScreen,
  type ThreadPairwisePreScreen,
} from "./pairwise";
import { defaultPairwiseComparator } from "./pairwise-runtime";
import {
  buildEvalHarness,
  collectPromotionReasons,
  computeEvalSummary,
  freezeHoldoutThreads,
  normalizeProposalInput,
  normalizeScore,
  sameLabels,
  threadKey,
  validateEvalInput,
} from "./core";
import {
  BLIND_LABELS,
  LearningError,
  type BlindCard,
  type EvalRun,
  type EvalSummary,
  type SkillVersion,
  type ThreadScore,
} from "./types";

/**
 * Neon-backed reviewed-learning engine (issue #90). Every query filters by
 * workspace_id; composite foreign keys keep lineage and gating evidence in the
 * same workspace. Timestamps convert between Drizzle Date and ISO strings at
 * this boundary; JSONB fields round-trip as objects/arrays.
 */

function toSkillVersion(row: LearningSkillVersion): SkillVersion {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    community: row.community,
    version: row.version,
    parentVersionId: row.parentVersionId,
    kind: row.kind as SkillVersion["kind"],
    diff: row.diff,
    exemplarIds: [...row.exemplarIds],
    rationale: row.rationale,
    status: row.status as SkillVersion["status"],
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    actor: row.actor,
    promotedAt: row.promotedAt ? row.promotedAt.toISOString() : null,
    promotedBy: row.promotedBy,
    evalRunId: row.evalRunId,
    rolledBackAt: row.rolledBackAt ? row.rolledBackAt.toISOString() : null,
    rolledBackBy: row.rolledBackBy,
  };
}

function toThreadScore(row: LearningEvalScore): ThreadScore {
  return {
    community: row.community,
    threadId: row.threadId,
    preferred: row.preferred as ThreadScore["preferred"],
    criticalCitation: [...row.criticalCitation],
    criticalPolicy: [...row.criticalPolicy],
    actor: row.actor,
    scoredAt: row.scoredAt.toISOString(),
  };
}

function toEvalRun(
  row: LearningEvalRun,
  scores: LearningEvalScore[],
  preScreen?: PairwisePreScreen,
): EvalRun {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    proposalId: row.proposalId,
    seed: row.seed,
    liftTargetPp: row.liftTargetPp,
    threads: row.threads,
    candidates: row.candidates,
    orders: row.orders,
    exemplarIds: [...row.exemplarIds],
    scores: scores.map(toThreadScore),
    ...(preScreen ? { preScreen } : {}),
    status: row.status as EvalRun["status"],
    createdAt: row.createdAt.toISOString(),
  };
}

function isMissingRelation(error: unknown): boolean {
  const dbError = ((error as Error | undefined)?.cause ?? error) as
    | { code?: string; message?: string }
    | undefined;
  return (
    dbError?.code === "42P01" ||
    /42P01|relation .* does not exist/i.test(dbError?.message ?? "")
  );
}

async function loadPreScreen(
  workspaceId: string,
  row: LearningEvalRun,
): Promise<PairwisePreScreen | undefined> {
  try {
    const rows = await getDb()
      .select({
        community: learningPairwise.community,
        threadId: learningPairwise.threadId,
        threshold: learningPairwise.threshold,
        result: learningPairwise.result,
      })
      .from(learningPairwise)
      .where(
        and(
          eq(learningPairwise.workspaceId, workspaceId),
          eq(learningPairwise.runId, row.id),
        ),
      );
    if (!rows.length) return undefined;
    const threads: Record<string, ThreadPairwisePreScreen> = {};
    for (const item of rows) {
      threads[threadKey(item.community, item.threadId)] =
        item.result as ThreadPairwisePreScreen;
    }
    const keys = row.threads.map((thread) =>
      threadKey(thread.community, thread.threadId),
    );
    const reviewOrder = [
      ...keys.filter((key) => threads[key]?.needsHumanFirst),
      ...keys.filter((key) => !threads[key]?.needsHumanFirst),
    ];
    return {
      threshold: rows[0]!.threshold,
      threads,
      reviewOrder,
    };
  } catch (error) {
    if (isMissingRelation(error)) return undefined;
    throw error;
  }
}

function workspaceVersion(workspaceId: string, id: string) {
  return and(
    eq(learningSkillVersions.workspaceId, workspaceId),
    eq(learningSkillVersions.id, id),
  );
}

async function loadVersionRow(
  workspaceId: string,
  id: string,
): Promise<LearningSkillVersion | null> {
  const [row] = await getDb()
    .select()
    .from(learningSkillVersions)
    .where(workspaceVersion(workspaceId, id));
  return row ?? null;
}

async function loadRunRow(
  workspaceId: string,
  id: string,
): Promise<LearningEvalRun | null> {
  const [row] = await getDb()
    .select()
    .from(learningEvalRuns)
    .where(
      and(eq(learningEvalRuns.workspaceId, workspaceId), eq(learningEvalRuns.id, id)),
    );
  return row ?? null;
}

async function scoresForRun(
  workspaceId: string,
  runId: string,
): Promise<LearningEvalScore[]> {
  return getDb()
    .select()
    .from(learningEvalScores)
    .where(
      and(
        eq(learningEvalScores.workspaceId, workspaceId),
        eq(learningEvalScores.runId, runId),
      ),
    )
    .orderBy(asc(learningEvalScores.scoredAt), asc(learningEvalScores.id));
}

async function findScore(
  workspaceId: string,
  runId: string,
  community: string,
  threadId: string,
): Promise<LearningEvalScore | null> {
  const [row] = await getDb()
    .select()
    .from(learningEvalScores)
    .where(
      and(
        eq(learningEvalScores.workspaceId, workspaceId),
        eq(learningEvalScores.runId, runId),
        eq(learningEvalScores.community, community),
        eq(learningEvalScores.threadId, threadId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export const neonLearningEngine: LearningEngine = {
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
    const eligible = await neonLearningEngine.retrieveLearningExemplars(workspaceId);
    const eligibleIds = new Set(
      eligible.filter((view) => view.source.community === community).map((view) => view.id),
    );
    if (!exemplarIds.every((id) => eligibleIds.has(id))) {
      throw new LearningError("invalid", "exemplar not eligible for learning");
    }
    const scope = await getDb()
      .select()
      .from(learningSkillVersions)
      .where(
        and(
          eq(learningSkillVersions.workspaceId, workspaceId),
          eq(learningSkillVersions.community, community),
        ),
      )
      .orderBy(desc(learningSkillVersions.createdAt), desc(learningSkillVersions.id));
    let parentVersionId: string | null;
    if (input.baseVersionId) {
      const parent = scope.find((row) => row.id === input.baseVersionId);
      if (!parent) throw new LearningError("invalid", "baseVersionId");
      parentVersionId = parent.id;
    } else {
      parentVersionId = scope.find((row) => row.status === "promoted")?.id ?? null;
    }
    const version = scope.reduce((max, row) => Math.max(max, row.version), 0) + 1;
    try {
      const [row] = await getDb()
        .insert(learningSkillVersions)
        .values({
          workspaceId,
          community,
          version,
          parentVersionId,
          kind,
          diff,
          exemplarIds: [...exemplarIds],
          rationale,
          status: "proposed",
        })
        .returning();
      if (!row) throw new Error("learning skill version insert returned no row");
      return toSkillVersion(row);
    } catch (error) {
      const dbError = ((error as Error | undefined)?.cause ?? error) as
        | { code?: string; constraint?: string }
        | undefined;
      if (
        dbError?.code === "23505" &&
        (dbError.constraint === undefined ||
          dbError.constraint === "learning_skill_versions_scope_version_uidx")
      ) {
        throw new LearningError("conflict", "concurrent proposal version");
      }
      throw error;
    }
  },

  async listProposals(workspaceId) {
    const rows = await getDb()
      .select()
      .from(learningSkillVersions)
      .where(eq(learningSkillVersions.workspaceId, workspaceId))
      .orderBy(desc(learningSkillVersions.createdAt), desc(learningSkillVersions.id));
    return rows.map(toSkillVersion);
  },

  async getProposal(workspaceId, id) {
    const row = await loadVersionRow(workspaceId, id);
    return row ? toSkillVersion(row) : null;
  },

  async decide(workspaceId, id, decision, actor) {
    const existing = await neonLearningEngine.getProposal(workspaceId, id);
    if (!existing) throw new LearningError("not_found");
    const nextStatus = decision === "approve" ? "approved" : "rejected";
    if (existing.status === nextStatus) return existing; // idempotent re-decide
    if (existing.status !== "proposed") throw new LearningError("conflict");
    const [row] = await getDb()
      .update(learningSkillVersions)
      .set({ status: nextStatus, decidedAt: new Date(), actor })
      .where(
        and(
          workspaceVersion(workspaceId, id),
          eq(learningSkillVersions.status, "proposed"),
        ),
      )
      .returning();
    if (row) return toSkillVersion(row);
    const current = await neonLearningEngine.getProposal(workspaceId, id);
    if (!current) throw new LearningError("not_found");
    if (current.status === nextStatus) return current;
    throw new LearningError("conflict");
  },

  async startEval(workspaceId, input) {
    const proposal = await neonLearningEngine.getProposal(workspaceId, input.proposalId);
    if (!proposal) throw new LearningError("not_found");
    if (proposal.status === "rejected") throw new LearningError("conflict");
    const { seed, liftTargetPp } = validateEvalInput(input);
    // A community-scoped skill is proven on its own community's holdout only,
    // and the retrieval arm draws only that community's reviewed guidance.
    const views = (await getExemplarStore().list(workspaceId)).filter(
      (view) => view.source.community === proposal.community,
    );
    const threads = freezeHoldoutThreads(views);
    if (threads.length === 0) throw new LearningError("invalid", "no holdout threads");
    const train = (await neonLearningEngine.retrieveLearningExemplars(workspaceId)).filter(
      (view) => view.source.community === proposal.community,
    );
    const harness = buildEvalHarness({ seed, proposal, threads, train });
    const [row] = await getDb()
      .insert(learningEvalRuns)
      .values({
        workspaceId,
        proposalId: proposal.id,
        seed,
        liftTargetPp,
        threads,
        ...harness,
        status: "open",
      })
      .returning();
    if (!row) throw new Error("learning eval run insert returned no row");
    const comparator = input.comparator ?? defaultPairwiseComparator(workspaceId);
    const preScreen = comparator
      ? await preScreenEvalRun({
          seed,
          threads,
          candidates: harness.candidates,
          comparator,
        })
      : undefined;
    if (preScreen) {
      try {
        await getDb()
          .insert(learningPairwise)
          .values(
            threads.map((thread) => ({
              workspaceId,
              runId: row.id,
              community: thread.community,
              threadId: thread.threadId,
              threshold: preScreen.threshold,
              result: preScreen.threads[threadKey(thread.community, thread.threadId)]!,
            })),
          );
      } catch (error) {
        // Pending migration 0016 is not applied until Liam approves it; the
        // eval still opens without persisted pre-screen rather than failing.
        if (!isMissingRelation(error)) throw error;
        return toEvalRun(row, [], preScreen);
      }
    }
    return toEvalRun(row, [], preScreen);
  },

  async getEval(workspaceId, id) {
    const row = await loadRunRow(workspaceId, id);
    if (!row) return null;
    return toEvalRun(
      row,
      await scoresForRun(workspaceId, id),
      await loadPreScreen(workspaceId, row),
    );
  },

  async blindCards(workspaceId, runId, community, threadId) {
    const runRow = await loadRunRow(workspaceId, runId);
    if (!runRow) throw new LearningError("not_found");
    const run = toEvalRun(runRow, []);
    const key = threadKey(community, threadId);
    const thread = run.threads.find((t) => threadKey(t.community, t.threadId) === key);
    if (!thread) throw new LearningError("not_found");
    // Cached guidance must still pass the live learning gate: a deleted,
    // excluded or opted-out train exemplar invalidates the cards that cached
    // its why text, so retracted guidance is never served indefinitely.
    if (run.exemplarIds.length > 0) {
      const live = await neonLearningEngine.retrieveLearningExemplars(workspaceId);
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
    const runRow = await loadRunRow(workspaceId, runId);
    if (!runRow) throw new LearningError("not_found");
    const key = threadKey(input.community, input.threadId);
    if (!runRow.threads.some((t) => threadKey(t.community, t.threadId) === key)) {
      throw new LearningError("invalid", "thread not in run");
    }
    const preScreen = await loadPreScreen(workspaceId, runRow);
    const { preferred, criticalCitation, criticalPolicy } = normalizeScore(input);
    const existing = await findScore(
      workspaceId,
      runId,
      input.community,
      input.threadId,
    );
    if (existing) {
      if (
        existing.preferred === preferred &&
        sameLabels(existing.criticalCitation, criticalCitation) &&
        sameLabels(existing.criticalPolicy, criticalPolicy)
      ) {
        return toEvalRun(runRow, await scoresForRun(workspaceId, runId), preScreen);
      }
      throw new LearningError("conflict");
    }
    try {
      await getDb()
        .insert(learningEvalScores)
        .values({
          workspaceId,
          runId,
          community: input.community,
          threadId: input.threadId,
          preferred,
          criticalCitation,
          criticalPolicy,
          actor: input.actor,
        });
    } catch (error) {
      const dbError = ((error as Error | undefined)?.cause ?? error) as
        | { code?: string; constraint?: string }
        | undefined;
      if (
        dbError?.code === "23505" &&
        (dbError.constraint === undefined ||
          dbError.constraint === "learning_eval_scores_run_thread_uidx")
      ) {
        const raced = await findScore(
          workspaceId,
          runId,
          input.community,
          input.threadId,
        );
        if (
          raced &&
          raced.preferred === preferred &&
          sameLabels(raced.criticalCitation, criticalCitation) &&
          sameLabels(raced.criticalPolicy, criticalPolicy)
        ) {
          return toEvalRun(runRow, await scoresForRun(workspaceId, runId), preScreen);
        }
        throw new LearningError("conflict");
      }
      throw error;
    }
    const scores = await scoresForRun(workspaceId, runId);
    const runForAgreement = toEvalRun(runRow, scores, preScreen);
    await emitHumanPairwiseAgreements({
      workspaceId,
      run: runForAgreement,
      community: input.community,
      threadId: input.threadId,
      preferred,
    });
    if (scores.length === runRow.threads.length) {
      const [updated] = await getDb()
        .update(learningEvalRuns)
        .set({ status: "complete" })
        .where(
          and(
            eq(learningEvalRuns.workspaceId, workspaceId),
            eq(learningEvalRuns.id, runId),
          ),
        )
        .returning();
      return toEvalRun(updated ?? { ...runRow, status: "complete" }, scores, preScreen);
    }
    return runForAgreement;
  },

  async summary(workspaceId, runId) {
    const runRow = await loadRunRow(workspaceId, runId);
    if (!runRow) throw new LearningError("not_found");
    const proposal = await neonLearningEngine.getProposal(workspaceId, runRow.proposalId);
    if (!proposal) throw new LearningError("not_found");
    const scores = await scoresForRun(workspaceId, runId);
    return computeEvalSummary(toEvalRun(runRow, scores), proposal);
  },

  async promote(workspaceId, proposalId, actor) {
    const proposal = await neonLearningEngine.getProposal(workspaceId, proposalId);
    if (!proposal) throw new LearningError("not_found");
    if (proposal.status === "promoted") return proposal; // idempotent re-promote
    const [latestRow] = await getDb()
      .select()
      .from(learningEvalRuns)
      .where(
        and(
          eq(learningEvalRuns.workspaceId, workspaceId),
          eq(learningEvalRuns.proposalId, proposal.id),
        ),
      )
      .orderBy(desc(learningEvalRuns.createdAt), desc(learningEvalRuns.id))
      .limit(1);
    let summary: EvalSummary | null = null;
    if (latestRow) {
      const scores = await scoresForRun(workspaceId, latestRow.id);
      summary = computeEvalSummary(toEvalRun(latestRow, scores), proposal);
    }
    const reasons = collectPromotionReasons(proposal.status, summary);
    if (reasons.length > 0) {
      throw new LearningError("gate_failed", "promotion gate failed", reasons);
    }
    await getDb()
      .update(learningSkillVersions)
      .set({ status: "superseded" })
      .where(
        and(
          eq(learningSkillVersions.workspaceId, workspaceId),
          eq(learningSkillVersions.community, proposal.community),
          eq(learningSkillVersions.status, "promoted"),
        ),
      );
    try {
      const [row] = await getDb()
        .update(learningSkillVersions)
        .set({
          status: "promoted",
          promotedAt: new Date(),
          promotedBy: actor,
          evalRunId: latestRow!.id,
        })
        .where(workspaceVersion(workspaceId, proposalId))
        .returning();
      if (!row) throw new LearningError("not_found");
      return toSkillVersion(row);
    } catch (error) {
      const dbError = ((error as Error | undefined)?.cause ?? error) as
        | { code?: string; constraint?: string }
        | undefined;
      if (
        dbError?.code === "23505" &&
        (dbError.constraint === undefined ||
          dbError.constraint === "learning_skill_versions_one_promoted_uidx")
      ) {
        throw new LearningError("conflict", "another version is already active");
      }
      throw error;
    }
  },

  async rollback(workspaceId, community, actor) {
    const [activeRow] = await getDb()
      .select()
      .from(learningSkillVersions)
      .where(
        and(
          eq(learningSkillVersions.workspaceId, workspaceId),
          eq(learningSkillVersions.community, community),
          eq(learningSkillVersions.status, "promoted"),
        ),
      )
      .orderBy(desc(learningSkillVersions.createdAt), desc(learningSkillVersions.id))
      .limit(1);
    if (!activeRow) throw new LearningError("conflict", "no active version");
    const parentRow = activeRow.parentVersionId
      ? await loadVersionRow(workspaceId, activeRow.parentVersionId)
      : null;
    // Only a version that previously passed approval+gates (superseded or
    // rolled_back) may become active again; a rejected/never-gated parent
    // falls back to the fixed baseline instead.
    const restorable =
      parentRow &&
      (parentRow.status === "superseded" || parentRow.status === "rolled_back")
        ? parentRow
        : null;
    // Instant restore; lineage is kept, not deleted. Both updates run in one
    // statement so a failed parent restore cannot leave the rule rolled back.
    const restorableId = restorable?.id ?? null;
    const result = await getDb().execute(sql`
      with active as (
        update learning_skill_versions
           set status = 'rolled_back', rolled_back_at = now(), rolled_back_by = ${actor}
         where workspace_id = ${workspaceId} and id = ${activeRow.id} and status = 'promoted'
         returning id
      ), restored as (
        update learning_skill_versions
           set status = 'promoted'
         where ${restorableId}::uuid is not null
           and workspace_id = ${workspaceId}
           and id = ${restorableId}::uuid
           and status in ('superseded', 'rolled_back')
         returning id
      )
      select (select id from active) as rolled_id, (select id from restored) as restored_id
    `);
    const rows = (result as { rows?: Array<Record<string, unknown>> }).rows ??
      (result as unknown as Array<Record<string, unknown>>);
    const rolledId = rows?.[0]?.rolled_id;
    if (typeof rolledId !== "string") throw new LearningError("conflict", "no active version");
    const rolledRow = await loadVersionRow(workspaceId, rolledId);
    if (!rolledRow) throw new Error("learning rollback row unavailable");
    const restoredId = rows?.[0]?.restored_id;
    const restoredRow = typeof restoredId === "string"
      ? await loadVersionRow(workspaceId, restoredId)
      : null;
    return {
      active: restoredRow ? toSkillVersion(restoredRow) : null,
      rolledBack: toSkillVersion(rolledRow),
    };
  },

  async activeVersion(workspaceId, community) {
    const [row] = await getDb()
      .select()
      .from(learningSkillVersions)
      .where(
        and(
          eq(learningSkillVersions.workspaceId, workspaceId),
          eq(learningSkillVersions.community, community),
          eq(learningSkillVersions.status, "promoted"),
        ),
      )
      .orderBy(desc(learningSkillVersions.createdAt), desc(learningSkillVersions.id))
      .limit(1);
    return row ? toSkillVersion(row) : null;
  },
};
