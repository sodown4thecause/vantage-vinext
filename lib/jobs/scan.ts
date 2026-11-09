import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@/lib/db/client";
import { scanRuns, workspaces } from "@/lib/db/schema";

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
};

export type ScanJobOutcome =
  | { outcome: "skipped"; reason: "not_queued" }
  | { outcome: "done" | "partial" }
  | { outcome: "failed" };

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

export async function finishScanRun(
  runId: string,
  result: ScanExecution,
): Promise<void> {
  await getDb()
    .update(scanRuns)
    .set({
      status: result.status,
      read: result.read,
      relevant: result.relevant,
      picked: result.picked,
      costUsd: result.costUsd,
      capped: result.capped,
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(scanRuns.id, runId), eq(scanRuns.status, "running")));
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
 * The scan itself.
 *
 * This repo has collectors but no `sources` table yet, so there is nothing a
 * scheduled scan could poll: the executor returns zero documents instead of
 * inventing traffic. The run lifecycle around it — claim, retry, terminal
 * state, cadence — is real. Slice 7 (issue #20) replaces this body with the
 * collector pipeline; nothing else in this module changes.
 *
 * shortcut: zero-document executor, upgrade with issue #20.
 */
export async function executeScan(_job: ScanJob): Promise<ScanExecution> {
  return {
    status: "done",
    read: 0,
    relevant: 0,
    picked: 0,
    costUsd: "0",
    capped: false,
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
    return { outcome: "failed" };
  }
}
