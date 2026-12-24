import { neon } from "@neondatabase/serverless";
import { scheduled } from "./schedule";

export default scheduled("daily-client-zero", async ({ start, end }) => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing Client Zero configuration");
  }
  const sql = neon(url);
  // Counts describe rows touched that day, not distinct people, threads or sales.
  // Decisions are latest-choice upserts counted by updated_at.
  // SUM returns null with no rows. Preserve decimal USD exactly as Postgres text.
  const [row] = await sql`
    select count(*)::int as runs,
           count(*) filter (where status = 'done')::int as done,
           count(*) filter (where status = 'partial')::int as partial,
           count(*) filter (where status = 'failed')::int as failed,
           count(*) filter (where status in ('queued', 'running'))::int as pending,
           count(*) filter (where capped)::int as capped,
           sum("read")::text as "read", sum(relevant)::text as relevant,
           sum(picked)::text as picked, sum(cost_usd)::text as "recordedCostUsd",
           (select count(*)::int from threads
             where workspace_id = ${workspace}
               and created_at >= ${start}::timestamptz and created_at < ${end}::timestamptz) as "threadsSaved",
           (select count(*)::int from scan_picks
             where workspace_id = ${workspace}
               and created_at >= ${start}::timestamptz and created_at < ${end}::timestamptz) as "picksSaved",
           (select count(*)::int from thread_decisions
             where workspace_id = ${workspace}
               and updated_at >= ${start}::timestamptz and updated_at < ${end}::timestamptz) as "decisionsRecorded",
           (select count(*)::int from thread_decisions
             where workspace_id = ${workspace}
               and updated_at >= ${start}::timestamptz and updated_at < ${end}::timestamptz
               and action = 'use') as "decisionsUse",
           (select count(*)::int from thread_decisions
             where workspace_id = ${workspace}
               and updated_at >= ${start}::timestamptz and updated_at < ${end}::timestamptz
               and action = 'edit') as "decisionsEdit",
           (select count(*)::int from thread_decisions
             where workspace_id = ${workspace}
               and updated_at >= ${start}::timestamptz and updated_at < ${end}::timestamptz
               and action = 'not_for_me') as "decisionsNotForMe",
           (select count(*)::int from thread_decisions
             where workspace_id = ${workspace}
               and updated_at >= ${start}::timestamptz and updated_at < ${end}::timestamptz
               and action = 'skip') as "decisionsSkip"
      from scan_runs
     where workspace_id = ${workspace}
       and created_at >= ${start}::timestamptz and created_at < ${end}::timestamptz
  `;
  const counts = ["runs", "done", "partial", "failed", "pending", "capped",
    "threadsSaved", "picksSaved", "decisionsRecorded",
    "decisionsUse", "decisionsEdit", "decisionsNotForMe", "decisionsSkip"];
  if (!row || !counts.every((key) => Number.isInteger(row[key]))) throw new Error("Missing aggregate");
  const coverage = row.runs === 0 ? "no_runs"
    : row.done === row.runs && row.capped === 0 ? "complete" : "incomplete";
  return { ok: true, coverage, ...row };
});
