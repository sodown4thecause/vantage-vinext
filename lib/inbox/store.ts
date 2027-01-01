import { sql, type SQL } from "drizzle-orm";

import { canonicalUrl } from "@/lib/collectors/firecrawl-forum-sweep";
import { getDb } from "@/lib/db/client";
import {
  decodeCursor, emptyCounts, encodeCursor, inboxQuerySchema,
  type InboxItem, type InboxPage, type InboxQuery, type InboxStatus,
} from "@/lib/inbox/items";
import { PLATFORM_HOSTS, PLATFORMS, platformOf, type Platform } from "@/lib/inbox/platform";
import { buildPostSpec } from "@/lib/inbox/spec";
import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";
import { memoryBackend } from "@/lib/workspace/access";

/**
 * Every thread any scan picked for one workspace, with its latest pick and the
 * founder's choice. The shadow gate's columns are never selected, so its verdict
 * cannot sway the choice (see lib/threads/store.ts). Drizzle 0.x has no typed
 * form for the host match, so this is SQL over the drizzle/0009 tables.
 */

export type InboxRunner = (statement: SQL) => Promise<Record<string, unknown>[]>;

const runOnNeon: InboxRunner = async (statement) =>
  (await getDb().execute(statement)).rows as Record<string, unknown>[];

const STATUS_WHERE: Record<InboxStatus, string> = {
  new: "action is null",
  answering: "action in ('use', 'edit')",
  skipped: "action in ('skip', 'not_for_me')",
  all: "true",
};

function inbox(workspaceId: string): SQL {
  const host = sql.raw("regexp_replace(lower(substring(t.url from '^[A-Za-z]+://([^/?#]+)')), ':[0-9]*$', '')");
  const platform = sql.join(
    Object.entries(PLATFORM_HOSTS).map(([name, pattern]) => sql`when ${host} ~ ${pattern} then ${name}::text`),
    sql` `,
  );
  return sql`with latest as (
    select distinct on (p.thread_id) p.thread_id, p.run_id, p.rank, p.score, p.reason, p.intent, p."window" as pick_window
    from scan_picks p
    where p.workspace_id = ${workspaceId}
    order by p.thread_id, p.created_at desc, p.id desc
  ), inbox as (
    select t.id as thread_id, t.url, t.title, t.source, t.excerpt, t.mocked, t.posted_at,
      latest.run_id, latest.rank, latest.score, latest.reason, latest.intent, latest.pick_window,
      d.action, d.skip_reason, d.reply_text,
      case ${platform} else 'other' end as platform
    from threads t
    join latest on latest.thread_id = t.id
    left join thread_decisions d on d.thread_id = t.id and d.workspace_id = t.workspace_id
    where t.workspace_id = ${workspaceId}
  )`;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const orNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

function toItem(row: Record<string, unknown>): InboxItem {
  const url = parseSafeHttpUrl(row.url)?.href ?? null;
  const posted = new Date(row.posted_at as string);
  const post = {
    url: url ?? "",
    title: text(row.title),
    excerpt: text(row.excerpt),
    postedAt: Number.isNaN(posted.getTime()) ? null : posted.toISOString(),
    sample: row.mocked === true,
    provider: text(row.source),
  };
  return {
    threadId: text(row.thread_id),
    runId: text(row.run_id),
    platform: platformOf(post.url),
    url,
    title: post.title,
    excerpt: post.excerpt,
    postedAt: post.postedAt,
    sample: post.sample,
    rank: Number(row.rank),
    score: Number(row.score),
    reason: text(row.reason),
    intent: text(row.intent),
    window: text(row.pick_window),
    action: orNull(row.action),
    skipReason: orNull(row.skip_reason),
    replyText: orNull(row.reply_text),
    spec: buildPostSpec(post),
  };
}

/** Narrows a page to one thread, or to recent posts. */
export type InboxMatch = { url?: string; threadId?: string; postedAfter?: string };

/** The caller authorizes `workspaceId`; `query.workspaceId` is never trusted here. */
export async function listInbox(
  workspaceId: string,
  query: InboxQuery,
  run: InboxRunner = runOnNeon,
  match: InboxMatch = {},
): Promise<InboxPage> {
  const column = sql.raw(query.sort === "best" ? "score" : "posted_at");
  const cursor = query.cursor ? decodeCursor(query.cursor, query.sort) : null;
  if (query.cursor && !cursor) throw new Error("invalid_cursor");
  const status = sql.raw(STATUS_WHERE[query.status]);
  const where = [status];
  if (query.platform) where.push(sql`platform = ${query.platform}`);
  if (match.url) where.push(sql`url in (${match.url}, ${canonicalUrl(match.url) ?? match.url})`);
  if (match.threadId) where.push(sql`thread_id = ${match.threadId}::uuid`);
  if (match.postedAfter) where.push(sql`posted_at >= ${match.postedAfter}::timestamptz`);
  if (cursor) {
    const type = sql.raw(query.sort === "best" ? "real" : "timestamptz");
    where.push(sql`(${column}, thread_id) < (${cursor.key}::${type}, ${cursor.threadId}::uuid)`);
  }

  const [rows, totals] = await Promise.all([
    run(sql`${inbox(workspaceId)}
      select *, ${column}::text as sort_key from inbox
      where ${sql.join(where, sql` and `)}
      order by ${column} desc, thread_id desc
      limit ${query.limit + 1}`),
    run(sql`${inbox(workspaceId)}
      select platform, count(*)::int as count from inbox where ${status} group by platform`),
  ]);

  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  const counts = emptyCounts();
  for (const row of totals) {
    if ((PLATFORMS as readonly string[]).includes(text(row.platform))) counts[row.platform as Platform] = Number(row.count);
  }
  return {
    items: page.map(toItem),
    nextCursor: rows.length > query.limit && last
      ? encodeCursor(query.sort, text(last.sort_key), text(last.thread_id))
      : null,
    counts,
  };
}

/** The link of one thread in this workspace, or null when it is not there. */
export async function threadUrl(workspaceId: string, threadId: string): Promise<string | null> {
  if (memoryBackend()) return null;
  const query = inboxQuerySchema.parse({ workspaceId, status: "all", limit: 1 });
  return (await listInbox(workspaceId, query, runOnNeon, { threadId })).items[0]?.url ?? null;
}
