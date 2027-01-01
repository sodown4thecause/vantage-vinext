import { neon } from "@neondatabase/serverless";
import { SKIP_REASONS } from "@/lib/gate/abstention-gate";
import { scheduled } from "./schedule";

/**
 * Daily counts of what was surfaced and what the founder did with it. Counts
 * only: no text, titles, URLs or ids. Unreviewed threads are reported because
 * without human labels nothing can be learned.
 */
const MIN_REASON_COUNT = 3;

export default scheduled("icp-signal-digest", async ({ start, end }) => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing ICP signal digest configuration");
  }
  const sql = neon(url);
  const saved = (await sql`
    select case
             when t.url ~* '^https?://news[.]ycombinator[.]com/' then 'hn'
             when t.url ~* '^https?://([a-z0-9-]+[.])*reddit[.]com/' then 'reddit'
             when t.url ~* '^https?://(www[.])?(x|twitter)[.]com/' then 'x'
             else 'other'
           end as platform,
           t.source,
           count(*)::int as threads,
           count(*) filter (where d.id is null)::int as undecided
      from threads t
      left join thread_decisions d on d.workspace_id = t.workspace_id and d.thread_id = t.id
     where t.workspace_id = ${workspace}::uuid and not t.mocked
       and t.created_at >= ${start}::timestamptz and t.created_at < ${end}::timestamptz
     group by 1, 2
     order by 3 desc, 1, 2
  `) as { platform: string; source: string; threads: number; undecided: number }[];
  const chosen = (await sql`
    select d.action, d.skip_reason as "skipReason", count(*)::int as count
      from thread_decisions d
      join threads t on t.workspace_id = d.workspace_id and t.id = d.thread_id
     where d.workspace_id = ${workspace}::uuid and not t.mocked
       and d.updated_at >= ${start}::timestamptz and d.updated_at < ${end}::timestamptz
     group by 1, 2
  `) as { action: string; skipReason: string | null; count: number }[];
  const [backlog] = await sql`
    select count(*)::int as undecided
      from threads t
     where t.workspace_id = ${workspace}::uuid and not t.mocked and t.created_at < ${end}::timestamptz
       and not exists (
         select 1 from thread_decisions d where d.workspace_id = t.workspace_id and d.thread_id = t.id)
  `;
  if (!backlog) throw new Error("Missing backlog aggregate");

  const decisions: Record<string, number> = {};
  const reasons = new Map<string, number>();
  for (const { action, skipReason, count } of chosen) {
    decisions[action] = (decisions[action] ?? 0) + count;
    if (action !== "skip") continue;
    const reason = (SKIP_REASONS as readonly (string | null)[]).includes(skipReason) ? skipReason! : "other";
    reasons.set(reason, (reasons.get(reason) ?? 0) + count);
  }
  const skipReasons: Record<string, number> = {};
  let other = 0;
  for (const [reason, count] of reasons) {
    if (reason === "other" || count < MIN_REASON_COUNT) other += count;
    else skipReasons[reason] = count;
  }
  if (other) skipReasons.other = other;

  return {
    ok: true,
    threadsSaved: saved.reduce((sum, row) => sum + row.threads, 0),
    undecidedFromDay: saved.reduce((sum, row) => sum + row.undecided, 0),
    undecidedBacklog: backlog.undecided as number,
    threads: saved.map(({ platform, source, threads }) => ({ platform, source, count: threads })),
    decisions,
    skipReasons,
  };
});
