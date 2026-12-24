import { afterAll, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { scanPicks, scanRuns, threads, workspaces } from "@/lib/db/schema";
import type { QueueItem } from "@/lib/jobs/queue";
import { claimScanRun, enqueueScanRun, finishScanRun, type ScanExecution } from "@/lib/jobs/scan";
import { saveDecision } from "@/lib/threads/decisions";
import { shadowJudgePicks } from "@/lib/threads/shadow";
import { listLatestPicks } from "@/lib/threads/store";
import { describeWithDb } from "./helpers/db";

const created: string[] = [];

async function workspace(): Promise<string> {
  const [row] = await getDb().insert(workspaces)
    .values({ name: "threads", slug: `threads-${crypto.randomUUID().slice(0, 8)}` })
    .returning({ id: workspaces.id });
  created.push(row!.id);
  return row!.id;
}

const item = (url: string): QueueItem => ({
  url, title: "MCP server times out", postedAt: "2026-12-23T10:00:00.000Z", window: "live", intent: "help",
  score: {
    signals: Object.fromEntries(["fit", "intent", "evidence", "momentum", "timing"]
      .map(name => [name, { score: 0.5, rationale: "because" }])) as QueueItem["score"]["signals"],
    overall: 0.5, draftable: true, scorerVersion: "five-signals/1.0.0",
  },
  provider: "monid", mocked: false, excerpt: "body",
});

const execution = (queue: QueueItem[]): ScanExecution => ({
  status: "done", read: queue.length, relevant: queue.length, picked: queue.length, costUsd: "0", capped: false,
  detail: { queue, isolated: [], failures: [] },
});

async function scan(workspaceId: string, queue: QueueItem[]): Promise<void> {
  const run = await enqueueScanRun(workspaceId, "scheduled");
  await claimScanRun(run.id);
  await finishScanRun(run.id, execution(queue));
  await finishScanRun(run.id, execution(queue)); // a replayed finish adds nothing
}

afterAll(async () => {
  if (created.length) await getDb().delete(workspaces).where(inArray(workspaces.id, created));
});

describeWithDb("saved threads", () => {
  it("keeps one row per thread across runs, in rank order, private to its workspace", async () => {
    const id = await workspace();
    const a = "https://www.reddit.com/comments/abc1/";
    const b = "https://www.reddit.com/comments/abc2/";
    await scan(id, [item(a), item(b)]);
    await scan(id, [item(b), item(a)]);

    expect(await getDb().select().from(threads).where(eq(threads.workspaceId, id))).toHaveLength(2);
    expect((await listLatestPicks(id)).map(row => [row.rank, row.url])).toEqual([[1, b], [2, a]]);
    expect(await listLatestPicks(await workspace())).toEqual([]);
    const [run] = await getDb().select({ status: scanRuns.status }).from(scanRuns).where(eq(scanRuns.workspaceId, id)).limit(1);
    expect(run?.status).toBe("done");
  }, 30_000); // many sequential queries, slower than the 5s default through the local Neon proxy

  it("records the choice and the shadow verdict without changing the queue", async () => {
    const id = await workspace();
    const url = "https://www.reddit.com/comments/abc9/";
    await scan(id, [{ ...item(url), postedAt: new Date().toISOString() }]);
    const [pick] = await listLatestPicks(id);
    const target = { workspaceId: id, threadId: pick!.threadId, runId: pick!.runId };

    let calls = 0;
    const decide = async () => {
      calls += 1;
      return { answers: Object.fromEntries(["alreadyAnswered", "liveOpening", "founderCanAdd", "concreteEvidence"]
        .map(name => [name, { type: "boolean" as const, probability: name === "alreadyAnswered" ? 0.9 : 0.8 }])) };
    };
    const spendStore = { reserve: async () => "r1", settle: async () => {}, denied: async () => {} };
    await shadowJudgePicks(id, pick!.runId, { env: {}, decide, spendStore });
    await shadowJudgePicks(id, pick!.runId, { env: {}, decide, spendStore }); // already judged

    const [row] = await getDb().select().from(scanPicks).where(eq(scanPicks.workspaceId, id));
    expect([row!.gateDecision, row!.gateReason, row!.gateRule]).toEqual(["skip", "already-answered", "residual_judge"]);
    expect(calls).toBe(1);

    expect(await saveDecision(id, { ...target, action: "use" })).toBe(true);
    expect(await saveDecision(id, { ...target, action: "skip", skipReason: "insufficient-evidence" })).toBe(true);
    expect(await saveDecision(await workspace(), { ...target, action: "use" })).toBe(false);
    const after = await listLatestPicks(id);
    expect(after.map(p => [p.url, p.action, p.skipReason])).toEqual([[url, "skip", "insufficient-evidence"]]);
    expect(after[0]).not.toHaveProperty("gateDecision");
  }, 30_000);
});
