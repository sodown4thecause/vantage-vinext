import { sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import type { Limits, MeteredKey } from "./plans";
import { usagePeriod } from "./usage";
import type { MeteredUsage, UsageCharge, UsageStore } from "./usage";

type PeriodRow = {
  period: string;
  scoredLeads: number;
  deepSearches: number;
  seoCredits: number;
  seoQuestions: number;
};

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  const maybe = result as { rows?: Array<Record<string, unknown>> };
  if (Array.isArray(maybe?.rows)) return maybe.rows;
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  return [];
}

function toNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function groupByPeriod(charges: UsageCharge[], now: Date): PeriodRow[] {
  const periods = new Map<string, PeriodRow>();
  const ensure = (period: string): PeriodRow => {
    let row = periods.get(period);
    if (!row) {
      row = { period, scoredLeads: 0, deepSearches: 0, seoCredits: 0, seoQuestions: 0 };
      periods.set(period, row);
    }
    return row;
  };
  const field: Record<MeteredKey, keyof Omit<PeriodRow, "period">> = {
    scored_leads_per_day: "scoredLeads",
    deep_searches_per_month: "deepSearches",
    seo_credits_per_month: "seoCredits",
    seo_questions_per_month: "seoQuestions",
  };
  for (const charge of charges) {
    ensure(usagePeriod(charge.key, now))[field[charge.key]] += charge.units;
  }
  return [...periods.values()];
}

function requestedValues(rows: PeriodRow[]): SQL {
  const values = rows.map(
    (row) => sql`(${row.period}::text, ${row.scoredLeads}::int, ${row.deepSearches}::int, ${row.seoCredits}::int, ${row.seoQuestions}::int)`,
  );
  return sql.join(values, sql`, `);
}

async function readRows(workspaceId: string, now: Date): Promise<{
  day: { scoredLeads: number };
  month: { deepSearches: number; seoCredits: number; seoQuestions: number };
}> {
  const dayPeriod = usagePeriod("scored_leads_per_day", now);
  const monthPeriod = usagePeriod("deep_searches_per_month", now);
  const result = await getDb().execute(sql`
    select period, scored_leads, deep_searches, seo_credits, seo_questions
    from workspace_usage
    where workspace_id = ${workspaceId}::uuid
      and period in (${dayPeriod}::text, ${monthPeriod}::text)`);
  let scoredLeads = 0;
  let deepSearches = 0;
  let seoCredits = 0;
  let seoQuestions = 0;
  for (const row of rowsOf(result)) {
    if (row.period === dayPeriod) scoredLeads = toNumber(row.scored_leads);
    if (row.period === monthPeriod) {
      deepSearches = toNumber(row.deep_searches);
      seoCredits = toNumber(row.seo_credits);
      seoQuestions = toNumber(row.seo_questions);
    }
  }
  return {
    day: { scoredLeads },
    month: { deepSearches, seoCredits, seoQuestions },
  };
}

/**
 * Neon HTTP has no interactive transactions, so a mixed charge is one SQL
 * statement: a guard CTE decides all-or-nothing, then the upsert writes every
 * touched period row only when the guard passed.
 */
export const neonUsageStore: UsageStore = {
  async consume(workspaceId, charges, limits, now) {
    if (charges.length === 0) return { allowed: true };
    const rows = groupByPeriod(charges, now);
    const caps = {
      scored: Math.max(0, Math.floor(limits.scored_leads_per_day)),
      deep: Math.max(0, Math.floor(limits.deep_searches_per_month)),
      credits: Math.max(0, Math.floor(limits.seo_credits_per_month)),
      questions: Math.max(0, Math.floor(limits.seo_questions_per_month)),
    };
    const requested = sql`(values ${requestedValues(rows)}) as req(period, scored_leads, deep_searches, seo_credits, seo_questions)`;
    const result = await getDb().execute(sql`
      with req as (${requested}),
      guard as (
        select bool_and(
          (req.scored_leads = 0 or coalesce(u.scored_leads, 0) + req.scored_leads <= ${caps.scored}::int)
          and (req.deep_searches = 0 or coalesce(u.deep_searches, 0) + req.deep_searches <= ${caps.deep}::int)
          and (req.seo_credits = 0 or coalesce(u.seo_credits, 0) + req.seo_credits <= ${caps.credits}::int)
          and (req.seo_questions = 0 or coalesce(u.seo_questions, 0) + req.seo_questions <= ${caps.questions}::int)
        ) as allowed
        from req
        left join workspace_usage u
          on u.workspace_id = ${workspaceId}::uuid and u.period = req.period
      ),
      written as (
        insert into workspace_usage (workspace_id, period, scored_leads, deep_searches, seo_credits, seo_questions, updated_at)
        select ${workspaceId}::uuid, req.period, req.scored_leads, req.deep_searches, req.seo_credits, req.seo_questions, now()
        from req cross join guard
        where guard.allowed
        on conflict (workspace_id, period) do update set
          scored_leads = workspace_usage.scored_leads + excluded.scored_leads,
          deep_searches = workspace_usage.deep_searches + excluded.deep_searches,
          seo_credits = workspace_usage.seo_credits + excluded.seo_credits,
          seo_questions = workspace_usage.seo_questions + excluded.seo_questions,
          updated_at = now()
        returning period
      )
      select (select count(*)::int from written) as written, (select allowed from guard) as allowed`);
    const row = rowsOf(result)[0];
    if (row && (row.allowed === true || row.allowed === "t")) {
      return { allowed: true };
    }
    const current = await readRows(workspaceId, now);
    const currentByKey: Record<MeteredKey, number> = {
      scored_leads_per_day: current.day.scoredLeads,
      deep_searches_per_month: current.month.deepSearches,
      seo_credits_per_month: current.month.seoCredits,
      seo_questions_per_month: current.month.seoQuestions,
    };
    const exceeded = charges
      .map((charge) => ({
        key: charge.key,
        used: currentByKey[charge.key] + charge.units,
        limit: Math.max(0, Math.floor(limits[charge.key])),
      }))
      .filter((item) => item.used > item.limit);
    return { allowed: false, exceeded };
  },

  async read(workspaceId, now) {
    const current = await readRows(workspaceId, now);
    const usage: MeteredUsage = {
      scored_leads_per_day: current.day.scoredLeads,
      deep_searches_per_month: current.month.deepSearches,
      seo_credits_per_month: current.month.seoCredits,
      seo_questions_per_month: current.month.seoQuestions,
    };
    return usage;
  },
};
