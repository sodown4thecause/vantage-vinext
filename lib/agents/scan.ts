import type { ConversationStore, RunStore } from "@/lib/agents/store";
import type { RankedConversation, ScanRequest, ScanResult } from "@/lib/agents/types";
import { getCollector } from "@/lib/collectors/registry";
import type { CollectorDeps } from "@/lib/collectors/types";
import { isPaidCallDenied } from "@/lib/providers/paid-call";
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
};

function isoNow(deps: ScanDeps): string {
  return (deps.now?.() ?? new Date()).toISOString();
}

export async function runScan(request: ScanRequest, deps: ScanDeps): Promise<ScanResult> {
  const { conversations, runs, profile } = deps;
  const existing = runs.getRun(request.operationId);
  if (existing?.status === "done") {
    // Idempotent replay: the scan already completed; return current ranked
    // state without re-collecting or re-scoring anything.
    const ranked = conversations.listRanked();
    return {
      operationId: request.operationId,
      collected: 0,
      scored: 0,
      skipped: 0,
      ranked,
      partial: false,
      failures: [],
      cursors: {},
      replayed: true,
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
      const alreadyCollected = runs
        .getRun(request.operationId)
        ?.milestones.some(m => m.key === milestoneKey);
      if (alreadyCollected) continue; // resume from last checkpoint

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
        if (result.failures?.length) failures.push(...result.failures);
        runs.addMilestone(request.operationId, {
          key: milestoneKey,
          at: isoNow(deps),
          detail: { conversations: result.conversations.length, partial: result.partial ?? false },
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
    runs.finishRun(request.operationId, "done", isoNow(deps));

    return {
      operationId: request.operationId,
      collected,
      scored,
      skipped,
      ranked,
      partial: failures.length > 0,
      failures,
      cursors,
      replayed: false,
    };
  } catch (error) {
    runs.finishRun(request.operationId, "failed", isoNow(deps),
      error instanceof Error ? error.message : String(error));
    throw error;
  }
}
