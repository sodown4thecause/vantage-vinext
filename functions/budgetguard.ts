import { neon } from "@neondatabase/serverless";
import { dailyLimit } from "@/lib/experiments/budget";
import { BUDGET_PROVIDERS, type BudgetProvider } from "@/lib/experiments/types";
import { scheduled } from "./schedule";

/** Provider names the live spend gate writes to usage_events, by budget. */
const LIVE_PROVIDERS: Record<string, BudgetProvider> = {
  "neon-gateway": "neon_gateway",
  neon_gateway: "neon_gateway",
  cloudflare_gateway: "cloudflare_gateway",
  firecrawl: "firecrawl",
  anyapi: "anyapi",
  treg: "treg_paid",
  dataforseo: "dataforseo",
};

/**
 * Hourly: counts live scan and DataForSEO spend against the same daily limits.
 * A stopped provider is refused to experiments; live scans keep their own gate.
 */
export default scheduled("budget-guard", async ({ scheduledAt }) => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing budget guard configuration");
  }
  const sql = neon(url);
  const day = scheduledAt.slice(0, 10);
  const rows = await sql`
    select meta->>'provider' as provider,
           count(*)::int as calls,
           coalesce(sum((meta->>'costUsd')::numeric), 0)::float8 as "costUsd"
      from usage_events
     where workspace_id = ${workspace}::uuid and kind in ('scan_call', 'dataforseo.usage')
       and created_at >= (${day}::date)::timestamp at time zone 'utc'
       and created_at < (${day}::date + 1)::timestamp at time zone 'utc'
     group by 1
  `;
  // Firecrawl is budgeted in credits; the ledger holds USD at this rate.
  const configured = Number(process.env.FIRECRAWL_CREDIT_USD);
  const creditUsd = configured > 0 ? configured : 0.01;
  const external = new Map<BudgetProvider, number>();
  let unknownProviderRows = 0;
  let unknownProviderUsd = 0;
  for (const row of rows) {
    const provider = Object.hasOwn(LIVE_PROVIDERS, String(row.provider)) ? LIVE_PROVIDERS[String(row.provider)] : undefined;
    if (!provider) {
      unknownProviderRows += Number(row.calls);
      unknownProviderUsd += Number(row.costUsd);
      continue;
    }
    const units = provider === "firecrawl" ? Number(row.costUsd) / creditUsd : Number(row.costUsd);
    external.set(provider, (external.get(provider) ?? 0) + units);
  }
  const stopped: BudgetProvider[] = [];
  const used: Record<string, number> = {};
  for (const provider of BUDGET_PROVIDERS) {
    const limit = dailyLimit(provider);
    const units = Number((external.get(provider) ?? 0).toFixed(6));
    used[provider] = units;
    const [row] = await sql`
      insert into provider_budget_days as budget
        (workspace_id, provider, day, limit_units, external, stopped_at, updated_at)
      values (${workspace}::uuid, ${provider}, ${day}::date, ${limit}::numeric, ${units}::numeric,
              case when ${units}::numeric >= ${limit}::numeric then now() end, now())
      on conflict (workspace_id, provider, day) do update
        set limit_units = excluded.limit_units,
            external = excluded.external,
            stopped_at = case when budget.reserved + excluded.external >= excluded.limit_units
              then coalesce(budget.stopped_at, now()) else budget.stopped_at end,
            updated_at = now()
      returning stopped_at is not null as stopped
    `;
    if (row?.stopped) stopped.push(provider);
  }
  return { ok: true, day, external: used, stopped, unknownProviderRows, unknownProviderUsd: Number(unknownProviderUsd.toFixed(6)) };
});
