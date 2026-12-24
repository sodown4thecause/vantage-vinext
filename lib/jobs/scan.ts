import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { runScan } from "@/lib/agents/scan";
import { InMemoryConversationStore, InMemoryRunStore, type ConversationStore, type RunStore } from "@/lib/agents/store";
import type { ScanProblemGroupSummary } from "@/lib/agents/types";
import type { CollectorDeps } from "@/lib/collectors/types";
import { getDb } from "@/lib/db/client";
import { scanRuns, workspaces } from "@/lib/db/schema";
import { planQueue, type QueuePlan } from "@/lib/jobs/queue";
import type { ProblemPipelineDeps } from "@/lib/queue/problem-pipeline";
import {
  readProblemRuntimeEnv,
  resolveProblemRuntimeDeps,
} from "@/lib/queue/problem-runtime";
import {
  CAPPED_COLLECTORS,
  isClientZero,
  isPaidCollector,
  loadWatchlist,
  type Watchlist,
  type WatchlistProblem,
  type WatchlistResolution,
} from "@/lib/jobs/watchlist";
import { createDailyCapGate, type SpendStore } from "@/lib/jobs/spend-cap";
import { shadowJudgePicks } from "@/lib/threads/shadow";
import { saveScanPicks } from "@/lib/threads/store";

/** Free-plan cadence. Plans are not modelled in this repo yet. */
export const DUE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const scanJobSchema = z.object({
  runId: z.uuid(),
  workspaceId: z.uuid(),
});

export type ScanJob = z.infer<typeof scanJobSchema>;

export type ScanExecution = {
  status: "done" | "partial";
  read: number;
  relevant: number;
  picked: number;
  costUsd: string;
  capped: boolean;
  /** What the run actually produced and what it refused; never a promise of N. */
  detail?: {
    queue: QueuePlan["items"];
    isolated: QueuePlan["isolated"];
    failures: string[];
    /** One line per source that ran: how many posts it kept. */
    sources?: string[];
    problemFindings?: string;
    problemGroups?: ScanProblemGroupSummary[];
  };
};

/** A scan with no runnable watchlist is a config error, not a successful scan. */
export class WatchlistIncompleteError extends Error {
  readonly problems: WatchlistProblem[];

  constructor(problems: WatchlistProblem[]) {
    super(`watchlist_incomplete: ${problems.join(", ")}`);
    this.name = "WatchlistIncompleteError";
    this.problems = problems;
  }
}

export type ExecuteScanDeps = {
  /** Test/profile seam; production reads `workspace_context`. */
  loadWatchlist?: (workspaceId: string) => Promise<WatchlistResolution>;
  /** Conversation/run stores for the scan core. Two runs in one isolate share them. */
  conversations?: ConversationStore;
  /** Run store; sharing it across calls is what makes a replay a replay. */
  runs?: RunStore;
  collectorDeps?: CollectorDeps;
  /** Test seam for the daily cap; production records spend in Neon. */
  spendStore?: SpendStore;
  now?: () => Date;
  problemAnalysis?: ProblemPipelineDeps;
};

export type ScanJobOutcome =
  | { outcome: "skipped"; reason: "not_queued" | "workspace_mismatch" }
  | { outcome: "done" | "partial" }
  | { outcome: "failed"; reason?: string };

export type DispatchTarget = "queue" | "workflow" | "none";

export type JobEnv = {
  SCAN_QUEUE?: { send(body: unknown): Promise<void> };
  SCAN_WORKFLOW?: {
    create(options: { id?: string; params?: unknown }): Promise<unknown>;
  };
};

/**
 * `cloudflare:workers` exists only in workerd. Reading it lazily keeps this
 * module importable under Node, where the queue and workflow simply are not
 * there and dispatch reports `none` instead of throwing.
 */
async function jobEnv(): Promise<JobEnv> {
  try {
    const { env } = (await import("cloudflare:workers")) as unknown as {
      env: JobEnv;
    };
    return env ?? {};
  } catch {
    return {};
  }
}

/**
 * Handing a run to the platform. The run id doubles as the Workflow instance
 * id, so a duplicate cron firing cannot create a second instance for the same
 * run; a duplicate queue message is absorbed by `claimScanRun`.
 */
export async function dispatchScanRun(
  job: ScanJob,
  target?: JobEnv,
): Promise<DispatchTarget> {
  const env = target ?? (await jobEnv());
  if (env.SCAN_QUEUE) {
    await env.SCAN_QUEUE.send(job);
    return "queue";
  }
  if (env.SCAN_WORKFLOW) {
    await env.SCAN_WORKFLOW.create({ id: job.runId, params: job });
    return "workflow";
  }
  return "none";
}

/**
 * Insert a run, or return the one already active for this workspace. The
 * partial unique index (`scan_runs_active_unique`) is what makes this safe
 * under concurrent callers: the loser of the insert race reads the winner.
 */
export async function enqueueScanRun(
  workspaceId: string,
  kind: "first" | "scheduled",
): Promise<{ id: string; created: boolean }> {
  const [inserted] = await getDb()
    .insert(scanRuns)
    .values({ workspaceId, kind })
    .onConflictDoNothing()
    .returning({ id: scanRuns.id });
  if (inserted) return { id: inserted.id, created: true };

  const [active] = await getDb()
    .select({ id: scanRuns.id })
    .from(scanRuns)
    .where(
      and(
        eq(scanRuns.workspaceId, workspaceId),
        sql`${scanRuns.status} in ('queued', 'running')`,
      ),
    )
    .limit(1);
  if (!active) throw new Error("scan run vanished between insert and read");
  return { id: active.id, created: false };
}

/**
 * Workspaces with no active run and no completed scan within the interval.
 *
 * "Last completed" is the newest `done`/`partial` run of any kind, not just
 * scheduled ones: a fresh workspace whose first scan finished ten minutes ago
 * must wait a full interval, while a workspace that has never completed a scan
 * is due now. Ordering is insertion order, and `limit` bounds one tick's work;
 * each run created here becomes active, so the next tick sees the rest.
 */
export async function listDueWorkspaceIds(
  now: Date = new Date(),
  limit = 25,
): Promise<string[]> {
  const cutoff = new Date(now.getTime() - DUE_INTERVAL_MS);
  const rows = await getDb()
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(sql`
      not exists (
        select 1 from ${scanRuns} r
        where r.workspace_id = ${workspaces.id}
          and r.status in ('queued', 'running')
      )
      and coalesce(
        (
          select max(r.finished_at) from ${scanRuns} r
          where r.workspace_id = ${workspaces.id}
            and r.status in ('done', 'partial')
        ),
        '-infinity'::timestamptz
      ) <= ${cutoff}
    `)
    .orderBy(workspaces.createdAt)
    .limit(limit);
  return rows.map((row) => row.id);
}

export type EnqueueDueResult = {
  due: number;
  enqueued: number;
  dispatched: Record<DispatchTarget, number>;
};

/** One cron tick: find due workspaces, create a run each, hand it onward. */
export async function enqueueDueScans(
  options: { now?: Date; limit?: number; dispatch?: typeof dispatchScanRun } = {},
): Promise<EnqueueDueResult> {
  const dispatch = options.dispatch ?? dispatchScanRun;
  const due = await listDueWorkspaceIds(options.now, options.limit);

  const dispatched: Record<DispatchTarget, number> = {
    queue: 0,
    workflow: 0,
    none: 0,
  };
  let enqueued = 0;
  for (const workspaceId of due) {
    const run = await enqueueScanRun(workspaceId, "scheduled");
    if (!run.created) continue;
    enqueued += 1;
    const target = await dispatch({ runId: run.id, workspaceId });
    dispatched[target] += 1;
  }
  return { due: due.length, enqueued, dispatched };
}

/**
 * Atomic claim: only one caller can move a run from `queued` to `running`.
 * A duplicate queue message, a retried Workflow step, or two Workers racing all
 * funnel through this single conditional UPDATE.
 */
export async function claimScanRun(
  runId: string,
): Promise<{ id: string; workspaceId: string; kind: "first" | "scheduled" } | null> {
  const [row] = await getDb()
    .update(scanRuns)
    .set({
      status: "running",
      startedAt: sql`coalesce(${scanRuns.startedAt}, now())`,
      attempts: sql`${scanRuns.attempts} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(scanRuns.id, runId), eq(scanRuns.status, "queued")))
    .returning({
      id: scanRuns.id,
      workspaceId: scanRuns.workspaceId,
      kind: scanRuns.kind,
    });
  return row ?? null;
}

function scanReport(result: ScanExecution): string | null {
  const failures = [...new Set(result.detail?.failures ?? [])];
  const sources = result.detail?.sources ?? [];
  if (!failures.length && !sources.some(line => line.includes(": kept 0 of "))) return null;
  // Counts first: long per-post failures must not push them past the cap.
  return [...sources, ...failures].join("\n").slice(0, 2_000);
}

export async function finishScanRun(
  runId: string,
  result: ScanExecution,
): Promise<void> {
  // Save the threads before marking the run finished, so a finished run is never
  // missing them. The workspace comes from the run row, not from the caller.
  let judgeFor: string | undefined;
  if (result.detail) console.log("[scan] sources", runId, JSON.stringify([...result.detail.sources ?? [], ...result.detail.failures]));
  if (result.detail?.queue.length) {
    const [run] = await getDb()
      .select({ workspaceId: scanRuns.workspaceId })
      .from(scanRuns)
      .where(and(eq(scanRuns.id, runId), eq(scanRuns.status, "running")));
    if (run) {
      await saveScanPicks(run.workspaceId, runId, result.detail.queue);
      judgeFor = run.workspaceId;
    }
  }
  await getDb()
    .update(scanRuns)
    .set({
      status: result.status,
      read: result.read,
      relevant: result.relevant,
      picked: result.picked,
      costUsd: result.costUsd,
      capped: result.capped,
      // Why a source added nothing: its failures, and what each one kept.
      error: scanReport(result),
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(scanRuns.id, runId), eq(scanRuns.status, "running")));
  // After the run is finished: the shadow gate only records, so it cannot fail a scan.
  if (judgeFor) {
    await shadowJudgePicks(judgeFor, runId).catch((error) =>
      console.error("[gate] shadow judging failed", runId, error instanceof Error ? error.name : "UnknownError"));
  }
}

export async function failScanRun(runId: string, error: unknown): Promise<void> {
  const message =
    error instanceof Error ? error.message : String(error ?? "unknown error");
  await getDb()
    .update(scanRuns)
    .set({
      status: "failed",
      error: message.slice(0, 500),
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(scanRuns.id, runId));
}

/**
 * The scan itself: watchlist in, queue items out.
 *
 * Order of operations is the safety story. The watchlist is resolved first and
 * a workspace with no topics or no approved source throws, so an unconfigured
 * job fails loudly instead of recording an empty "done" scan. A metered source
 * runs only for the Client Zero workspace, only for `CAPPED_COLLECTORS`, and
 * always behind the daily cap gate built here: a gate passed by the caller never
 * unlocks one. Collection, scoring and ranking are the existing `runScan` core.
 */
export async function executeScan(
  job: ScanJob,
  deps: ExecuteScanDeps = {},
): Promise<ScanExecution> {
  const env = deps.collectorDeps?.env ?? (await readProblemRuntimeEnv()) as Record<string, string | undefined>;
  const resolve = deps.loadWatchlist ?? ((id) => loadWatchlist(id, env));
  const resolution = await resolve(job.workspaceId);
  if (!resolution.ok) throw new WatchlistIncompleteError(resolution.problems);

  const watchlist: Watchlist = resolution.watchlist;
  const paid = watchlist.sources.filter((source) => isPaidCollector(source.collector));
  const cappedAllowed = isClientZero(job.workspaceId, env)
    && paid.every((source) => (CAPPED_COLLECTORS as readonly string[]).includes(source.collector));
  if (paid.length && !cappedAllowed) {
    throw new WatchlistIncompleteError(["paid_source_not_enabled"]);
  }
  if (!watchlist.sources.length) {
    throw new WatchlistIncompleteError(["no_approved_source"]);
  }
  const cap = paid.length ? createDailyCapGate(job.workspaceId, env, deps.spendStore) : undefined;
  const collectorDeps = cap ? { ...deps.collectorDeps, env, gate: cap.gate } : deps.collectorDeps;

  const now = deps.now ?? (() => new Date());
  const problemAnalysis = resolveProblemRuntimeDeps(
    deps.problemAnalysis,
    await readProblemRuntimeEnv(),
  );
  const result = await runScan(
    { workspaceId: job.workspaceId, operationId: job.runId, sources: watchlist.sources },
    {
      conversations: deps.conversations ?? new InMemoryConversationStore(),
      runs: deps.runs ?? new InMemoryRunStore(),
      profile: watchlist.profile,
      now,
      ...(collectorDeps ? { collectorDeps } : {}),
      problemAnalysis,
    },
  );

  const plan = planQueue(result.ranked, {
    liveHours: watchlist.liveHours,
    archivalDays: watchlist.archivalDays,
    maxItems: watchlist.maxItems,
    now: now().getTime(),
  });

  const problemGroups: ScanProblemGroupSummary[] | undefined =
    result.problemGroups?.map(({ group, finding }) => ({
      id: group.id,
      title: group.title,
      outcome: group.outcome,
      finding,
    }));

  return {
    status: result.failures.length ? "partial" : "done",
    read: result.collected,
    relevant: result.scored,
    picked: plan.items.length,
    costUsd: cap ? cap.spentUsd().toFixed(6) : "0",
    capped: plan.capped || Boolean(cap?.capped()),
    detail: {
      queue: plan.items,
      isolated: plan.isolated,
      failures: result.failures,
      sources: result.sources,
      ...(result.problemFindings !== undefined
        ? { problemFindings: result.problemFindings }
        : {}),
      ...(problemGroups ? { problemGroups } : {}),
    },
  };
}

/**
 * One message: claim, execute, finish. A claim miss means the run was already
 * handled (duplicate delivery) and is reported as skipped, not as an error, so
 * the platform does not retry it. A failure is terminal for this run: the next
 * cron tick enqueues a fresh one rather than reviving a half-run row.
 */
export async function runScanJob(
  input: unknown,
  execute: (job: ScanJob) => Promise<ScanExecution> = executeScan,
): Promise<ScanJobOutcome> {
  const job = scanJobSchema.parse(input);
  const claimed = await claimScanRun(job.runId);
  if (!claimed) return { outcome: "skipped", reason: "not_queued" };

  // The claim is the only authority on which workspace this run belongs to. A
  // message naming a different workspace is malformed: fail it instead of
  // scanning one workspace's sources against another workspace's run row.
  if (claimed.workspaceId !== job.workspaceId) {
    await failScanRun(job.runId, new Error("scan job workspace mismatch"));
    return { outcome: "skipped", reason: "workspace_mismatch" };
  }

  try {
    const result = await execute({ runId: job.runId, workspaceId: claimed.workspaceId });
    await finishScanRun(job.runId, result);
    return { outcome: result.status };
  } catch (error) {
    await failScanRun(job.runId, error);
    console.error(
      "[scan] run failed",
      job.runId,
      error instanceof Error ? error.message : "unknown error",
    );
    return { outcome: "failed", reason: error instanceof Error ? error.message : "unknown error" };
  }
}
