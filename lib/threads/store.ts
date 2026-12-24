import { and, asc, desc, eq, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { scanPicks, scanRuns, threadDecisions, threads } from "@/lib/db/schema";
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
  return getDb()
    .select({
      threadId: threads.id, runId: scanPicks.runId, rank: scanPicks.rank,
      url: threads.url, title: threads.title, source: threads.source,
      excerpt: threads.excerpt, mocked: threads.mocked, postedAt: threads.postedAt,
      score: scanPicks.score, model: scanPicks.model, reason: scanPicks.reason,
      intent: scanPicks.intent, window: scanPicks.window,
      // The gate's shadow verdict is left out on purpose, so it cannot sway the choice.
      action: threadDecisions.action, skipReason: threadDecisions.skipReason, replyText: threadDecisions.replyText,
    })
    .from(scanPicks)
    .innerJoin(threads, and(eq(threads.id, scanPicks.threadId), eq(threads.workspaceId, scanPicks.workspaceId)))
    .leftJoin(threadDecisions, and(eq(threadDecisions.threadId, threads.id), eq(threadDecisions.workspaceId, threads.workspaceId)))
    .where(and(eq(scanPicks.workspaceId, workspaceId), eq(scanPicks.runId, latest.runId)))
    .orderBy(asc(scanPicks.rank));
}
