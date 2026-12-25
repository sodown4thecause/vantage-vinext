import { and, asc, desc, eq, gte, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { scanPicks, scanRuns, threadDecisions, threads } from "@/lib/db/schema";
import {
  applyHelpGate,
  isGateUncertain,
  parseGateProbabilities,
} from "@/lib/gate/active-learning";
import { loadActiveGateThresholds } from "@/lib/gate/thresholds";
import { threadKey, type QueueItem } from "@/lib/jobs/queue";

/** Saved threads and why each scan picked them (issue #179). Every query is workspace-scoped. */

/** Upsert the threads, then record this run's ranking. Safe to replay. */
export async function saveScanPicks(workspaceId: string, runId: string, items: QueueItem[]): Promise<void> {
  if (!items.length) return;
  const keyed = items.map(item => ({ item, key: threadKey(item.url) ?? item.url }));
  const saved = await getDb()
    .insert(threads)
    .values(keyed.map(({ item, key }) => ({
      workspaceId,
      threadKey: key,
      url: item.url,
      title: item.title.slice(0, 300),
      source: item.provider,
      excerpt: item.excerpt,
      mocked: item.mocked,
      postedAt: new Date(item.postedAt),
    })))
    .onConflictDoUpdate({
      target: [threads.workspaceId, threads.threadKey],
      set: {
        url: sql`excluded.url`, title: sql`excluded.title`, source: sql`excluded.source`,
        excerpt: sql`excluded.excerpt`, mocked: sql`excluded.mocked`, postedAt: sql`excluded.posted_at`,
      },
    })
    .returning({ id: threads.id, key: threads.threadKey });
  const ids = new Map(saved.map(row => [row.key, row.id]));
  await getDb()
    .insert(scanPicks)
    .values(keyed.map(({ item, key }, index) => ({
      workspaceId,
      runId,
      threadId: ids.get(key)!,
      rank: index + 1,
      score: item.score.overall,
      model: item.score.scorerVersion,
      reason: Object.entries(item.score.signals).map(([name, signal]) => `${name}: ${signal.rationale}`).join("; ").slice(0, 1_000),
      intent: item.intent,
      window: item.window,
    })))
    .onConflictDoNothing();
}

/** The newest completed scan's picks, in rank order. Empty when that scan picked nothing. */
export async function listLatestPicks(workspaceId: string) {
  const [latest] = await getDb()
    .select({ runId: scanRuns.id })
    .from(scanRuns)
    .where(and(eq(scanRuns.workspaceId, workspaceId), sql`${scanRuns.status} in ('done', 'partial')`))
    .orderBy(desc(scanRuns.createdAt))
    .limit(1);
  if (!latest) return [];
  const rows = await getDb()
    .select({
      threadId: threads.id, runId: scanPicks.runId, rank: scanPicks.rank,
      url: threads.url, title: threads.title, source: threads.source,
      excerpt: threads.excerpt, mocked: threads.mocked, postedAt: threads.postedAt,
      score: scanPicks.score, model: scanPicks.model, reason: scanPicks.reason,
      intent: scanPicks.intent, window: scanPicks.window,
      // The gate's shadow verdict is left out on purpose, so it cannot sway the choice.
      action: threadDecisions.action, skipReason: threadDecisions.skipReason, replyText: threadDecisions.replyText,
      // Only used to compute the active-learning marker, never returned raw.
      gateModel: scanPicks.gateModel,
      gateRationale: scanPicks.gateRationale,
    })
    .from(scanPicks)
    .innerJoin(threads, and(eq(threads.id, scanPicks.threadId), eq(threads.workspaceId, scanPicks.workspaceId)))
    .leftJoin(threadDecisions, and(eq(threadDecisions.threadId, threads.id), eq(threadDecisions.workspaceId, threads.workspaceId)))
    .where(and(eq(scanPicks.workspaceId, workspaceId), eq(scanPicks.runId, latest.runId)))
    .orderBy(asc(scanPicks.rank));

  const platformOf = (url: string): "hn" | "reddit" | "x" => {
    try {
      const host = new URL(url).hostname.replace(/^www\./, "");
      if (host === "news.ycombinator.com") return "hn";
      return host === "reddit.com" || host.endsWith(".reddit.com") ? "reddit" : "x";
    } catch {
      return "x";
    }
  };
  const startOfUtcDay = new Date();
  startOfUtcDay.setUTCHours(0, 0, 0, 0);
  const todayRows = await getDb()
    .select({
      runId: scanPicks.runId,
      url: threads.url,
      gateModel: scanPicks.gateModel,
      gateRationale: scanPicks.gateRationale,
    })
    .from(scanPicks)
    .innerJoin(threads, and(eq(threads.id, scanPicks.threadId), eq(threads.workspaceId, scanPicks.workspaceId)))
    .where(and(eq(scanPicks.workspaceId, workspaceId), gte(scanPicks.createdAt, startOfUtcDay)));
  const thresholdCache = new Map<string, Awaited<ReturnType<typeof loadActiveGateThresholds>>>();
  const pending = new Map<string, { modelId: string; platform: string }>();
  for (const row of [...rows, ...todayRows]) {
    if (!row.gateModel || !Object.keys(parseGateProbabilities(row.gateRationale)).length) continue;
    const platform = platformOf(row.url);
    const key = `${row.gateModel}\u0000${platform}`;
    if (!pending.has(key)) pending.set(key, { modelId: row.gateModel, platform });
  }
  await Promise.all(
    [...pending.entries()].map(async ([key, { modelId, platform }]) => {
      thresholdCache.set(
        key,
        await loadActiveGateThresholds(workspaceId, modelId, platform),
      );
    }),
  );
  const thresholdsFor = (row: { url: string; gateModel: string | null }) => {
    const platform = platformOf(row.url);
    return thresholdCache.get(`${row.gateModel ?? ""}\u0000${platform}`) ?? {};
  };
  const alreadyFlaggedToday = todayRows.filter(
    (row) =>
      row.runId !== latest.runId &&
      isGateUncertain(parseGateProbabilities(row.gateRationale), thresholdsFor(row)),
  ).length;
  const flagged = applyHelpGate(rows, {
    thresholds: thresholdsFor,
    alreadyFlaggedToday,
  });
  // Strip the raw shadow rationale; the queue only learns the help-gate flag.
  return flagged.map(({ gateModel: _gateModel, gateRationale: _gateRationale, ...pick }) => pick);
}
