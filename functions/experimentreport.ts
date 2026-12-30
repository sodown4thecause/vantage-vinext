import { neon } from "@neondatabase/serverless";
import { buildDailyReport, type ReportInput } from "@/lib/experiments/report";
import { scheduled } from "./schedule";

/** Builds and stores yesterday's experiment report. Slugs and counts only. */
export default scheduled("experiment-report", async ({ start }) => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing experiment report configuration");
  }
  const sql = neon(url);
  const day = start.slice(0, 10);
  const experiments = (await sql`
    select id, slug, source, (decision_rule->>'minN')::int as "minN"
      from experiments
     where workspace_id = ${workspace}::uuid
  `) as unknown as ReportInput["experiments"];
  const results = (await sql`
    select experiment_id as "experimentId",
           run_day::text as "runDay",
           status,
           verdict,
           n,
           critical_regressions as "criticalRegressions",
           details->'items' as items,
           details->>'candidate' as candidate
      from eval_results
     where workspace_id = ${workspace}::uuid
       and run_day between ${day}::date - 27 and ${day}::date
     order by run_day, started_at
  `) as unknown as ReportInput["results"];
  const budgets = await sql`
    select provider,
           reserved + external as used,
           limit_units as "limit",
           stopped_at is not null as stopped
      from provider_budget_days
     where workspace_id = ${workspace}::uuid and day = ${day}::date
  `;
  const report = buildDailyReport({
    day,
    experiments,
    results,
    budgets: budgets.map((row) => ({
      provider: row.provider,
      used: Number(row.used),
      limit: Number(row.limit),
      stopped: row.stopped,
    })),
  });
  await sql`
    insert into experiment_reports (workspace_id, day, report)
    values (${workspace}::uuid, ${day}::date, ${JSON.stringify(report)}::jsonb)
    on conflict (workspace_id, day) do update set report = excluded.report, created_at = now()
  `;
  return { ok: true, ...report };
});
