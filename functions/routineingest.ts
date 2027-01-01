import { neon } from "@neondatabase/serverless";
import { z } from "zod";
import { decideVerdict } from "@/lib/experiments/decision";
import { payloadSha256, routineResultSchema } from "@/lib/experiments/routine-results";
import { scheduled } from "./schedule";

const HOUR = 3_600_000;
const STALE_MS = 14 * 24 * HOUR;

const ruleSchema = z.object({
  direction: z.enum(["higher", "lower"]),
  minN: z.number(),
  minDelta: z.number(),
  maxCritical: z.number().optional(),
});

/**
 * Turns queued Aside routine results into eval_results. Payloads are untrusted:
 * they are validated again, the verdict is computed from the stored rule, and
 * only `counts` and the candidate date reach details. The payload is cleared once
 * handled, because its note and links are free text. The HTTP driver has no interactive transaction,
 * so each row is claimed and recorded by one statement.
 */
export default scheduled("routine-ingest", async ({ scheduledAt }) => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing routine ingest configuration");
  }
  const sql = neon(url);
  const pending = await sql`
    select id, payload
      from routine_inbox
     where workspace_id = ${workspace}::uuid and status = 'pending'
     order by created_at, id
     limit 50
  `;
  const experiments = pending.length
    ? await sql`
        select id, slug, status, decision_rule as rule
          from experiments
         where workspace_id = ${workspace}::uuid and source = 'aside'
      `
    : [];
  const now = Date.parse(scheduledAt);
  let ingested = 0;
  let duplicates = 0;
  const rejected: Record<string, number> = {};

  for (const row of pending) {
    const parsed = routineResultSchema.safeParse(row.payload);
    const result = parsed.success ? parsed.data : null;
    const experiment = experiments.find((item) => item.slug === `aside-${result?.routine}`);
    const rule = ruleSchema.safeParse(experiment?.rule);
    const runAt = result ? Date.parse(result.runAt) : 0;
    const reason = !result
      ? "invalid_payload"
      : !experiment || !rule.success
        ? "unknown_experiment"
        : experiment.status !== "active"
          ? "inactive_experiment"
        : runAt > now + HOUR
          ? "future_run"
          : runAt < now - STALE_MS
            ? "stale_run"
            : null;

    if (reason || !result || !experiment || !rule.success) {
      await sql`
        update routine_inbox
           set status = 'rejected', reject_reason = ${reason}, payload = '{}'::jsonb, processed_at = now()
         where workspace_id = ${workspace}::uuid and id = ${row.id} and status = 'pending'
      `;
      rejected[reason!] = (rejected[reason!] ?? 0) + 1;
      continue;
    }

    const details = { ...result.counts, ...(result.candidate ? { candidate: result.candidate } : {}) };
    const done = result.status === "done";
    const baseline = done ? result.baseline : null;
    const variant = done ? result.variant : null;
    const delta = baseline === null || variant === null ? null : variant - baseline;
    const critical = done ? result.criticalRegressions : 0;
    const verdict = done ? decideVerdict(rule.data, result) : null;
    const [outcome] = await sql`
      with claimed as (
        update routine_inbox
           set status = 'ingested', payload = '{}'::jsonb, processed_at = now()
         where workspace_id = ${workspace}::uuid
           and id in (
             select id from routine_inbox
              where workspace_id = ${workspace}::uuid and id = ${row.id} and status = 'pending'
                for update skip locked
           )
        returning workspace_id
      ), inserted as (
        insert into eval_results
          (workspace_id, experiment_id, run_key, run_day, status, n, baseline, variant,
           delta, verdict, critical_regressions, details, started_at, finished_at)
        select workspace_id, ${experiment.id}::uuid, ${`routine:${payloadSha256(result)}`},
               ${new Date(runAt).toISOString().slice(0, 10)}::date, ${result.status}::text, ${result.n}::int,
               ${baseline}::real, ${variant}::real, ${delta}::real, ${verdict}::text, ${critical}::int,
               ${JSON.stringify(details)}::jsonb, ${result.runAt}::timestamptz, now()
          from claimed
        on conflict (experiment_id, run_key) do nothing
        returning id
      )
      select (select count(*) from claimed)::int as claimed,
             (select count(*) from inserted)::int as inserted
    `;
    if (outcome?.inserted) ingested += 1;
    else if (outcome?.claimed) duplicates += 1;
  }

  return { ok: true, pending: pending.length, ingested, duplicates, rejected };
});
