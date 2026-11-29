import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { scanRuns, workspaces } from "@/lib/db/schema";
import {
  DUE_INTERVAL_MS,
  claimScanRun,
  enqueueDueScans,
  enqueueScanRun,
  finishScanRun,
  listDueWorkspaceIds,
  runScanJob,
} from "@/lib/jobs/scan";
import { neonScanService } from "@/lib/scan/neon-repository";
import { firstScanId } from "@/lib/scan/repository";
import { describeWithDb } from "./helpers/db";

const created: string[] = [];

async function workspace(): Promise<string> {
  const [row] = await getDb()
    .insert(workspaces)
    .values({
      name: "scan",
      slug: `scan-${crypto.randomUUID().slice(0, 8)}`,
    })
    .returning({ id: workspaces.id });
  created.push(row!.id);
  return row!.id;
}

async function run(workspaceId: string, kind: "first" | "scheduled") {
  const result = await enqueueScanRun(workspaceId, kind);
  return result;
}

afterAll(async () => {
  if (created.length > 0) {
    await getDb().delete(workspaces).where(inArray(workspaces.id, created));
  }
});

describeWithDb("scan jobs", () => {
  it("keeps at most one active run per workspace", async () => {
    const id = await workspace();
    const first = await run(id, "scheduled");
    const second = await run(id, "scheduled");

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
  });

  it("treats a new workspace as due, a queued run as not due, and an old finish as due", async () => {
    const id = await workspace();

    expect(await listDueWorkspaceIds()).toContain(id);

    const queued = await run(id, "scheduled");
    expect(await listDueWorkspaceIds()).not.toContain(id);

    // A run only finishes from `running`; claim first, as the job does.
    await claimScanRun(queued.id);
    await finishScanRun(queued.id, {
      status: "done",
      read: 1,
      relevant: 1,
      picked: 0,
      costUsd: "0",
      capped: false,
    });
    // Finished just now: the interval has not elapsed.
    expect(await listDueWorkspaceIds()).not.toContain(id);

    await getDb()
      .update(scanRuns)
      .set({ finishedAt: new Date(Date.now() - 2 * DUE_INTERVAL_MS) })
      .where(eq(scanRuns.id, queued.id));
    expect(await listDueWorkspaceIds()).toContain(id);
  });

  it("claims a queued run exactly once under concurrent callers", async () => {
    const id = await workspace();
    const queued = await run(id, "scheduled");

    const claims = await Promise.all([
      claimScanRun(queued.id),
      claimScanRun(queued.id),
    ]);
    const winners = claims.filter((row) => row !== null);

    expect(winners).toHaveLength(1);
    expect(winners[0]?.workspaceId).toBe(id);

    const [row] = await getDb()
      .select({ status: scanRuns.status, attempts: scanRuns.attempts })
      .from(scanRuns)
      .where(eq(scanRuns.id, queued.id));
    expect(row).toEqual({ status: "running", attempts: 1 });
  });

  it("runs a job to done, then skips the redelivered message", async () => {
    const id = await workspace();
    const queued = await run(id, "scheduled");
    const job = { runId: queued.id, workspaceId: id };

    const first = await runScanJob(job, async () => ({
      status: "done",
      read: 7,
      relevant: 4,
      picked: 2,
      costUsd: "0.000000",
      capped: false,
    }));
    expect(first).toEqual({ outcome: "done" });

    const [row] = await getDb()
      .select()
      .from(scanRuns)
      .where(eq(scanRuns.id, queued.id));
    expect(row?.status).toBe("done");
    expect(row?.read).toBe(7);
    expect(row?.finishedAt).not.toBeNull();

    expect(await runScanJob(job)).toEqual({
      outcome: "skipped",
      reason: "not_queued",
    });
  });

  it("marks a failed executor as a terminal failed run instead of throwing", async () => {
    const id = await workspace();
    const queued = await run(id, "scheduled");

    const outcome = await runScanJob(
      { runId: queued.id, workspaceId: id },
      async () => {
        throw new Error("collector exploded");
      },
    );
    expect(outcome).toMatchObject({ outcome: "failed", reason: "collector exploded" });

    const [row] = await getDb()
      .select()
      .from(scanRuns)
      .where(eq(scanRuns.id, queued.id));
    expect(row?.status).toBe("failed");
    expect(row?.error).toContain("collector exploded");
  });

  it("enqueues one run per due workspace and dispatches each once", async () => {
    const id = await workspace();
    const dispatched: string[] = [];

    const result = await enqueueDueScans({
      dispatch: async (job) => {
        dispatched.push(job.runId);
        return "queue";
      },
    });

    expect(result.enqueued).toBeGreaterThanOrEqual(1);
    expect(dispatched.length).toBe(result.enqueued);
    expect(result.dispatched.queue).toBe(result.enqueued);

    const rows = await getDb()
      .select({ id: scanRuns.id, status: scanRuns.status })
      .from(scanRuns)
      .where(eq(scanRuns.workspaceId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("queued");
  });

  it("reports the first-scan run and refuses to invent one for a stranger", async () => {
    const id = await workspace();
    const queued = await run(id, "first");

    const status = await neonScanService.getFirstScanStatus(id);
    expect(status.run?.status).toBe("queued");
    expect(status.run?.read).toBe(0);

    const started = await neonScanService.startFirstScan(id);
    expect(started.status).toBe("queued");

    const empty = await neonScanService.getFirstScanStatus(
      "00000000-0000-4000-8000-000000000000",
    );
    expect(empty.run).toBeNull();
    expect(firstScanId(id)).toBe(`first-${id}`);
    expect(queued.created).toBe(true);
  });
});
