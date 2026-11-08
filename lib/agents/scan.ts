import type { RunStore, SourceCursorStore } from "@/lib/agents/store";
import type {
  RunRecord,
  ScanRequest,
  ScanResult,
  ScanSourceCheckpoint,
  ScoreBatchResult,
} from "@/lib/agents/types";
import type { ScoreBatchContext } from "@/lib/agents/score-batch";
import { getCollector } from "@/lib/collectors/registry";
import type { CollectedConversation, CollectorDeps } from "@/lib/collectors/types";
import { isPaidCallDenied } from "@/lib/providers/paid-call";
import { compareRanked, type ProductProfile } from "@/lib/scoring/five-signals";

/**
 * Deterministic collect → scorer-RPC → checkpoint pipeline. The collector DO
 * owns cursors and run state; FiveSignalScorerAgent owns ranked rows. Every
 * source is checkpointed with its raw batch before scoring, then with its
 * scored batch. A completed run replays only its stored result, never current
 * global rankings.
 */
export type ScanScorer = (
  conversations: readonly CollectedConversation[],
  profile: ProductProfile,
  operationId: string,
  context: ScoreBatchContext,
) => Promise<ScoreBatchResult> | ScoreBatchResult;

export type ScanDeps = {
  runs: RunStore;
  cursors: SourceCursorStore;
  profile: ProductProfile;
  scoreBatch: ScanScorer;
  collectorDeps?: CollectorDeps;
  now?: () => Date;
};

/** Per-DO in-flight sharing; persistent checkpoints handle actual eviction. */
const activeScans = new WeakMap<RunStore, Map<string, Promise<ScanResult>>>();

function isoNow(deps: ScanDeps): string {
  return (deps.now?.() ?? new Date()).toISOString();
}

function validateRequest(request: ScanRequest): void {
  if (!request.workspaceId || !request.operationId) {
    throw new Error("Scan workspaceId and operationId are required.");
  }
  const ids = request.sources.map(source => source.sourceId);
  if (new Set(ids).size !== ids.length) throw new Error("Scan sourceId values must be unique per run.");
}

function assertMatchingRun(existing: RunRecord | undefined, request: ScanRequest): void {
  if (!existing) return;
  if (existing.workspaceId !== request.workspaceId) {
    throw new Error(`operationId ${request.operationId} belongs to another workspace.`);
  }
  if (existing.scanRequest && JSON.stringify(existing.scanRequest) !== JSON.stringify(request)) {
    throw new Error(`operationId ${request.operationId} was already used for a different scan request.`);
  }
}

/**
 * Concurrent duplicates join the active promise. The follower gets the same
 * complete result marked as replayed and never invokes collectors or scorer.
 */
export async function runScan(request: ScanRequest, deps: ScanDeps): Promise<ScanResult> {
  validateRequest(request);
  assertMatchingRun(deps.runs.getRun(request.operationId), request);
  let active = activeScans.get(deps.runs);
  if (!active) {
    active = new Map();
    activeScans.set(deps.runs, active);
  }
  const inFlight = active.get(request.operationId);
  if (inFlight) return inFlight.then(result => ({ ...result, replayed: true }));

  const execution = executeScan(request, deps);
  const tracked = execution.finally(() => {
    active.delete(request.operationId);
  });
  active.set(request.operationId, tracked);
  return tracked;
}

async function executeScan(request: ScanRequest, deps: ScanDeps): Promise<ScanResult> {
  const { runs, cursors, profile } = deps;
  let existing = runs.getRun(request.operationId);
  if (existing?.status === "done") {
    if (!existing.result) {
      throw new Error(
        `Completed scan ${request.operationId} has no stored result; refusing an unfaithful replay.`,
      );
    }
    return { ...existing.result, replayed: true };
  }

  if (!existing) {
    runs.beginRun({
      operationId: request.operationId,
      agent: "GtmCollectorAgent",
      workspaceId: request.workspaceId,
      status: "running",
      startedAt: isoNow(deps),
      milestones: [],
      scanRequest: request,
      checkpoints: {},
    });
  } else {
    // Upgrade an interrupted prototype run by attaching its immutable input.
    if (!existing.scanRequest) {
      runs.beginRun({ ...existing, scanRequest: request, checkpoints: existing.checkpoints ?? {} });
    }
    if (existing.status === "failed") runs.resumeRun(request.operationId);
  }

  try {
    for (let index = 0; index < request.sources.length; index += 1) {
      const source = request.sources[index]!;
      let checkpoint = runs.getRun(request.operationId)?.checkpoints?.[source.sourceId];
      if (checkpoint?.status === "scored") continue;

      if (!checkpoint) {
        const collector = getCollector(source.collector);
        if (!collector) {
          checkpoint = failedSourceCheckpoint(
            source.sourceId,
            isoNow(deps),
            `${source.sourceId}: unknown collector ${source.collector}`,
          );
          runs.saveScanCheckpoint(request.operationId, checkpoint);
          runs.addMilestone(request.operationId, {
            key: `collected:${source.sourceId}`,
            at: isoNow(deps),
            detail: { conversations: 0, partial: true },
          });
          continue;
        }

        const storedCursor = cursors.getCursor(request.workspaceId, source.sourceId);
        const startCursor = source.cursor !== undefined ? source.cursor : storedCursor;
        try {
          const collectedAt = isoNow(deps);
          const result = await collector.run(
            {
              workspaceId: request.workspaceId,
              sourceId: source.sourceId,
              config: source.config,
              ...(startCursor !== undefined ? { cursor: startCursor } : {}),
            },
            deps.collectorDeps,
          );
          const nextCursor = result.nextState?.cursor !== undefined
            ? result.nextState.cursor
            : startCursor;
          checkpoint = {
            sourceId: source.sourceId,
            status: "collected",
            collectedAt,
            conversations: result.conversations,
            collected: 0,
            scored: 0,
            skipped: 0,
            ranked: [],
            failures: [...(result.failures ?? [])],
            ...(nextCursor !== undefined ? { cursor: nextCursor } : {}),
          };
          // Persist raw results before advancing the cursor or calling another DO.
          runs.saveScanCheckpoint(request.operationId, checkpoint);
          if (nextCursor !== undefined) {
            cursors.putCursor(request.workspaceId, source.sourceId, nextCursor, collectedAt);
          }
        } catch (error) {
          // Collector/provider failures are source-level partial results. The
          // failed approval attempt itself remains durable in the approval store.
          const message = error instanceof Error ? error.message : String(error);
          checkpoint = failedSourceCheckpoint(
            source.sourceId,
            isoNow(deps),
            `${source.sourceId}: ${message}`,
          );
          runs.saveScanCheckpoint(request.operationId, checkpoint);
          runs.addMilestone(request.operationId, {
            key: `collected:${source.sourceId}`,
            at: isoNow(deps),
            detail: { conversations: 0, partial: true, paidCallDenied: isPaidCallDenied(error) },
          });
          continue;
        }
      }

      // Rebuild URL de-duplication from all earlier raw source batches.
      const run = runs.getRun(request.operationId);
      const seen = new Set<string>();
      for (let prior = 0; prior < index; prior += 1) {
        const priorId = request.sources[prior]!.sourceId;
        for (const row of run?.checkpoints?.[priorId]?.conversations ?? []) seen.add(row.url);
      }
      const unique: CollectedConversation[] = [];
      for (const conversation of checkpoint.conversations) {
        if (seen.has(conversation.url)) continue;
        seen.add(conversation.url);
        unique.push(conversation);
      }

      // Scorer failures propagate: the run stays resumable from this raw batch
      // and does not get mislabeled as a completed partial collection.
      const scored = await deps.scoreBatch(unique, profile, request.operationId, {
        operationId: request.operationId,
        workspaceId: request.workspaceId,
        sourceId: source.sourceId,
        now: checkpoint.collectedAt,
      });
      checkpoint = {
        ...checkpoint,
        status: "scored",
        completedAt: isoNow(deps),
        collected: unique.length,
        scored: scored.scored,
        skipped: scored.skipped,
        ranked: scored.ranked,
      };
      runs.saveScanCheckpoint(request.operationId, checkpoint);
      runs.addMilestone(request.operationId, {
        key: `collected:${source.sourceId}`,
        at: isoNow(deps),
        detail: {
          conversations: checkpoint.conversations.length,
          collected: checkpoint.collected,
          scored: checkpoint.scored,
          skipped: checkpoint.skipped,
          partial: checkpoint.failures.length > 0,
        },
      });
    }

    // Assemble exclusively from per-source checkpoints so resume and replay
    // include all prior batches, failures and cursors.
    const completed = runs.getRun(request.operationId);
    const ranked: ScanResult["ranked"] = [];
    const failures: string[] = [];
    const resultCursors: Record<string, string | null> = {};
    let collected = 0;
    let scored = 0;
    let skipped = 0;
    for (const source of request.sources) {
      const checkpoint = completed?.checkpoints?.[source.sourceId];
      if (!checkpoint || checkpoint.status !== "scored") {
        throw new Error(`Source ${source.sourceId} has no completed checkpoint.`);
      }
      collected += checkpoint.collected;
      scored += checkpoint.scored;
      skipped += checkpoint.skipped;
      ranked.push(...checkpoint.ranked);
      failures.push(...checkpoint.failures);
      const cursor = checkpoint.cursor !== undefined
        ? checkpoint.cursor
        : cursors.getCursor(request.workspaceId, source.sourceId);
      if (cursor !== undefined) resultCursors[source.sourceId] = cursor;
    }
    ranked.sort(compareRanked);

    runs.addMilestone(request.operationId, {
      key: "scored", at: isoNow(deps), detail: { scored, skipped },
    });
    runs.addMilestone(request.operationId, {
      key: "stored", at: isoNow(deps), detail: { ranked: ranked.length },
    });
    const result: ScanResult = {
      operationId: request.operationId,
      collected,
      scored,
      skipped,
      ranked,
      partial: failures.length > 0,
      failures,
      cursors: resultCursors,
      replayed: false,
    };
    runs.saveScanResult(request.operationId, result);
    runs.finishRun(request.operationId, "done", isoNow(deps));
    return result;
  } catch (error) {
    runs.finishRun(
      request.operationId,
      "failed",
      isoNow(deps),
      error instanceof Error ? error.message : String(error),
    );
    throw error;
  }
}

function failedSourceCheckpoint(
  sourceId: string,
  at: string,
  failure: string,
): ScanSourceCheckpoint {
  return {
    sourceId,
    status: "scored",
    collectedAt: at,
    completedAt: at,
    conversations: [],
    collected: 0,
    scored: 0,
    skipped: 0,
    ranked: [],
    failures: [failure],
  };
}
