import { and, desc, eq, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { scanRuns } from "@/lib/db/schema";
import { dispatchScanRun, enqueueScanRun } from "@/lib/jobs/scan";
import { buildFirstScanStatus } from "./repository";
import type {
  FirstScanRunView,
  FirstScanStatusView,
  ScanService,
  ScanStatus,
} from "./types";

const TIME_ZONE = "UTC";
/** Free-plan cadence; plans are not modelled in this repo yet. */
const SCAN_INTERVAL_HOURS = 24;

function view(row: typeof scanRuns.$inferSelect): FirstScanRunView {
  return {
    status: row.status as ScanStatus,
    read: row.read,
    relevant: row.relevant,
    picked: row.picked,
    costUsd: row.costUsd,
    capped: row.capped,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

/**
 * The first scan is the run of `kind = 'first'` a sign-in creates. Its status is
 * whatever the row says; nothing here invents progress, so a run that never left
 * `queued` reports `queued`.
 */
export const neonScanService: ScanService = {
  async getFirstScanStatus(workspaceId: string): Promise<FirstScanStatusView> {
    const db = getDb();
    const [run] = await db
      .select()
      .from(scanRuns)
      .where(
        and(eq(scanRuns.workspaceId, workspaceId), eq(scanRuns.kind, "first")),
      )
      .orderBy(desc(scanRuns.createdAt))
      .limit(1);

    const [lastScheduled] = await db
      .select({ finishedAt: scanRuns.finishedAt })
      .from(scanRuns)
      .where(
        and(
          eq(scanRuns.workspaceId, workspaceId),
          eq(scanRuns.kind, "scheduled"),
          sql`${scanRuns.status} in ('done', 'partial')`,
        ),
      )
      .orderBy(desc(scanRuns.finishedAt))
      .limit(1);

    return buildFirstScanStatus({
      run: run ? view(run) : null,
      timeZone: TIME_ZONE,
      lastPolledAt: lastScheduled?.finishedAt?.toISOString() ?? null,
      scanIntervalHours: SCAN_INTERVAL_HOURS,
    });
  },

  async startFirstScan(workspaceId: string): Promise<{ status: string }> {
    const run = await enqueueScanRun(workspaceId, "first");
    if (run.created) {
      try {
        await dispatchScanRun({ runId: run.id, workspaceId });
      } catch (error) {
        // The run is durable; a failed hand-off must not fail the request. The
        // row stays queued and the next tick's claim path picks it up.
        console.error(
          "[first-scan] dispatch failed",
          error instanceof Error ? error.message : "unknown error",
        );
      }
    }

    const [row] = await getDb()
      .select({ status: scanRuns.status })
      .from(scanRuns)
      .where(eq(scanRuns.id, run.id))
      .limit(1);
    return { status: row?.status ?? "queued" };
  },
};
