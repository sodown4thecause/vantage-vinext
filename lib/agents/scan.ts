import type { ConversationStore, RunStore } from "@/lib/agents/store";
import type { RankedConversation, ScanRequest, ScanResult } from "@/lib/agents/types";
import { getCollector } from "@/lib/collectors/registry";
import type { CollectorDeps } from "@/lib/collectors/types";
import { isPaidCallDenied } from "@/lib/providers/paid-call";
import {
  analyzeProblemThreads,
  type ProblemPipelineDeps,
} from "@/lib/queue/problem-pipeline";
import { resolveProblemRuntimeDeps } from "@/lib/queue/problem-runtime";
import type { ProblemThreadInput } from "@/lib/queue/problem-groups";
import {
  compareRanked,
  scoreConversation,
  SCORER_VERSION,
  type ConversationScorer,
  type ProductProfile,
} from "@/lib/scoring/five-signals";

/**
 * Scan-agent core (issue #7) — the deterministic body of `GtmCollectorAgent`
 * with `FiveSignalScorerAgent` handoff, factored out of the Durable Object so
 * the whole collect → dedupe → score → store pipeline is testable in plain
 * node. The DO wrapper supplies real collector deps (paid-call gate, env) and
 * SQLite stores; tests supply fakes.
 *
 * Durability contract:
 * - `operationId` is idempotent: a completed run replays its stored result
 *   instead of re-collecting (queue retries, cron overlaps, crash recovery).
 * - Milestones (`collected:<source>`, `scored`, `stored`) are recorded as the
 *   run progresses, so an interrupted run resumes from its last checkpoint.
 * - Threads already ranked at the current SCORER_VERSION are skipped, making
 *   thread/scorer-version batches idempotent (ADR Section 1 scorer row).
 * - Paid-call denial is terminal for that source, never retried by ladders;
 *   the scan reports it as a failure and stays partial.
 */

export type ScanDeps = {
  conversations: ConversationStore;
  runs: RunStore;
  profile: ProductProfile;
  /** Forwarded to collectors (gate, fetchImpl, env). */
  collectorDeps?: CollectorDeps;
  /** Injectable clock (tests). */
  now?: () => Date;
  /**
   * Optional scorer seam (e.g. createTypedDecisionScorer). Omitted by default:
   * scans use the deterministic heuristic scorer and make no live calls.
   */
  scorer?: ConversationScorer;
  /**
   * Optional problem-clustering seams (embed/synthesize/decide). Omitted by
   * default: the deterministic grouping and formatter run with no live calls.
   */
  problemAnalysis?: ProblemPipelineDeps;
};

export const SCAN_PROBLEM_MAX_GROUPS = 5;
export const SCAN_PROBLEM_FINDING_CHARS = 1_200;

function isoNow(deps: ScanDeps): string {
  return (deps.now?.() ?? new Date()).toISOString();
}

type ProblemFields = Pick<
  ScanResult,
  "problemPlan" | "problemGroups" | "problemFindings"
>;

async function problemFieldsFor(
  request: ScanRequest,
  ranked: RankedConversation[],
  deps: ScanDeps,
): Promise<ProblemFields> {
  try {
    const inputs: ProblemThreadInput[] = ranked.map((row) => ({
      workspaceId: request.workspaceId,
      conversation: row.conversation,
      resolution: "unknown",
      score: row.score,
    }));
    const analysis = await analyzeProblemThreads(
      inputs,
      {
        workspaceId: request.workspaceId,
        profile: deps.profile,
        now: Date.parse(isoNow(deps)),
        maxGroups: SCAN_PROBLEM_MAX_GROUPS,
        finding: { maxChars: SCAN_PROBLEM_FINDING_CHARS },
      },
      resolveProblemRuntimeDeps(deps.problemAnalysis),
    );
    return {
      problemPlan: analysis.plan,
      problemGroups: analysis.groups,
      problemFindings: analysis.findings,
    };
  } catch {
    // Problem analysis is additive: it must never fail or retry a scan.
    return {};
  }
}

const sourceLine = (sourceId: string, kept: number, dropped: number): string =>
  `${sourceId}: kept ${kept} of ${kept + dropped}`;

export async function runScan(request: ScanRequest, deps: ScanDeps): Promise<ScanResult> {
  const { conversations, runs, profile } = deps;
  const existing = runs.getRun(request.operationId);
  if (existing?.status === "done") {
    // Idempotent replay: the scan already completed; return current ranked
    // state without re-collecting or re-scoring anything.
    const ranked = conversations.listRanked();
    const problem = await problemFieldsFor(request, ranked, deps);
    return {
      operationId: request.operationId,
      collected: 0,
      scored: 0,
      skipped: 0,
      ranked,
      partial: false,
      failures: [],
      sources: [],
      cursors: {},
      replayed: true,
      ...problem,
    };
  }

  if (!existing) {
    runs.beginRun({
      operationId: request.operationId,
      agent: "GtmCollectorAgent",
      workspaceId: request.workspaceId,
      status: "running",
      startedAt: isoNow(deps),
      milestones: [],
    });
  }

  const failures: string[] = [];
  const sources: string[] = [];
  const cursors: Record<string, string | null> = {};
  const ranked: RankedConversation[] = [];
  let collected = 0;
  let scored = 0;
  let skipped = 0;
  const seen = new Set<string>();
  // Rescore skip set, loaded once and maintained as batches are stored.
  const scorerVersion = deps.scorer?.version ?? SCORER_VERSION;
  const alreadyRanked = conversations.rankedUrls(scorerVersion);

  try {
    for (const source of request.sources) {
      const milestoneKey = `collected:${source.sourceId}`;
      const checkpoint = runs
        .getRun(request.operationId)
        ?.milestones.find(m => m.key === milestoneKey);
      if (checkpoint) { // resume from last checkpoint, keeping its report line
        const { conversations: kept, dropped } = (checkpoint.detail ?? {}) as { conversations?: number; dropped?: number };
        if (kept !== undefined) sources.push(sourceLine(source.sourceId, kept, dropped ?? 0));
        continue;
      }

      const collector = getCollector(source.collector);
      if (!collector) {
        failures.push(`${source.sourceId}: unknown collector ${source.collector}`);
        continue;
      }

      try {
        const result = await collector.run(
          {
            workspaceId: request.workspaceId,
            sourceId: source.sourceId,
            config: source.config,
            ...(source.cursor !== undefined ? { cursor: source.cursor } : {}),
          },
          deps.collectorDeps,
        );
        // Report before scoring, so a scorer failure cannot lose what was read.
        collected += result.dropped ?? 0;
        sources.push(sourceLine(source.sourceId, result.conversations.length, result.dropped ?? 0));
        const batch: RankedConversation[] = [];
        for (const conversation of result.conversations) {
          if (seen.has(conversation.url)) continue;
          seen.add(conversation.url);
          collected += 1;
          if (alreadyRanked.has(conversation.url)) {
            skipped += 1;
            continue;
          }
          alreadyRanked.add(conversation.url);
          const score = deps.scorer
            ? await deps.scorer.score(conversation, profile)
            : scoreConversation(conversation, profile, {
                now: Date.parse(isoNow(deps)),
                cost: { workspaceId: request.workspaceId, sourceKey: source.sourceId },
              });
          batch.push({ conversation, score, operationId: request.operationId, rankedAt: isoNow(deps) });
        }
        for (const row of batch) conversations.upsertRanked(row);
        ranked.push(...batch);
        scored += batch.length;
        if (result.nextState?.cursor !== undefined) {
          cursors[source.sourceId] = result.nextState.cursor;
        }
        if (result.failures?.length) failures.push(...result.failures.map(reason => `${source.sourceId}: ${reason}`));
        runs.addMilestone(request.operationId, {
          key: milestoneKey,
          at: isoNow(deps),
          detail: { conversations: result.conversations.length, dropped: result.dropped ?? 0, partial: result.partial ?? false },
        });
      } catch (error) {
        if (isPaidCallDenied(error)) {
          // Terminal by policy: surface the approval/denial, do not retry.
          failures.push(`${source.sourceId}: ${(error as Error).message}`);
        } else {
          failures.push(`${source.sourceId}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }

    runs.addMilestone(request.operationId, { key: "scored", at: isoNow(deps), detail: { scored, skipped } });
    ranked.sort(compareRanked);
    runs.addMilestone(request.operationId, { key: "stored", at: isoNow(deps), detail: { ranked: ranked.length } });
    const problem = await problemFieldsFor(request, ranked, deps);
    runs.finishRun(request.operationId, "done", isoNow(deps));

    return {
      operationId: request.operationId,
      collected,
      scored,
      skipped,
      ranked,
      partial: failures.length > 0,
      failures,
      sources,
      cursors,
      replayed: false,
      ...problem,
    };
  } catch (error) {
    runs.finishRun(request.operationId, "failed", isoNow(deps),
      error instanceof Error ? error.message : String(error));
    throw error;
  }
}
