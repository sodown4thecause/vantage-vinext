import { neon } from "@neondatabase/serverless";
import { scheduled } from "./schedule";

export default scheduled("daily-client-zero", async ({ start, end }) => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing Client Zero configuration");
  }
  const sql = neon(url);
  // Counts describe scan runs opened that day, not distinct threads or sales.
  // SUM returns null with no rows. Preserve decimal USD exactly as Postgres text.
  const [row] = await sql`
    select count(*)::int as runs,
           count(*) filter (where status = 'done')::int as done,
           count(*) filter (where status = 'partial')::int as partial,
           count(*) filter (where status = 'failed')::int as failed,
           count(*) filter (where status in ('queued', 'running'))::int as pending,
           count(*) filter (where capped)::int as capped,
           sum("read")::text as "read", sum(relevant)::text as relevant,
           sum(picked)::text as picked, sum(cost_usd)::text as "recordedCostUsd"
      from scan_runs
     where workspace_id = ${workspace}
       and created_at >= ${start}::timestamptz and created_at < ${end}::timestamptz
  `;
  if (!row || !Number.isInteger(row.runs)) throw new Error("Missing aggregate");
  const coverage = row.runs === 0 ? "no_runs"
    : row.done === row.runs && row.capped === 0 ? "complete" : "incomplete";
  return { ok: true, coverage, ...row };
});
