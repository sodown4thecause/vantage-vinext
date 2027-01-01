import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import {
  findGscOpportunities,
  isThinSite,
  previousWindow,
  type GscRow,
  type GscRule,
} from "@/lib/seo/gsc-opportunities";
import { scheduled } from "./schedule";

/** Search Console takes up to three days to finish a day's numbers. */
const DATA_LAG_DAYS = 3;

/**
 * Weekly Search Console rules. Each workspace only ever sees rows from the site
 * it connected. The report has counts only: no queries, pages, sites or ids.
 */
export default scheduled("gsc-opportunities", async ({ end }) => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Missing GSC opportunities configuration");
  const sql = neon(url);
  const pairs = (await sql`
    select distinct workspace_id as "workspaceId", site_url as "siteUrl"
      from gsc_query_snapshots
     order by 1, 2
  `) as { workspaceId: string; siteUrl: string }[];

  const workspaces = new Map<string, string[]>();
  for (const { workspaceId, siteUrl } of pairs) {
    workspaces.set(workspaceId, [...(workspaces.get(workspaceId) ?? []), siteUrl]);
  }

  const byRule: Partial<Record<GscRule, number>> = {};
  let failed = 0;
  let sites = 0;
  let thinSites = 0;
  let opportunities = 0;
  for (const [workspace, siteUrls] of workspaces) {
    try {
      for (const site of siteUrls) {
        const result = await runSite(sql, workspace, site, end.slice(0, 10));
        sites += 1;
        if (result.thin) thinSites += 1;
        for (const { rule } of result.inserted) {
          byRule[rule] = (byRule[rule] ?? 0) + 1;
          opportunities += 1;
        }
      }
    } catch {
      failed += 1;
    }
  }
  return {
    ok: failed === 0 || failed < workspaces.size,
    status: workspaces.size ? "done" : "no_data",
    workspaces: workspaces.size,
    failed,
    sites,
    thinSites,
    opportunities,
    byRule,
  };
});

async function runSite(sql: NeonQueryFunction<false, false>, workspace: string, site: string, day: string) {
  const [latest] = await sql`
    select day_start::text as "start", day_end::text as "end"
      from gsc_query_snapshots
     where workspace_id = ${workspace}::uuid and site_url = ${site}
       and day_end <= ${day}::date - ${DATA_LAG_DAYS}::int
     order by day_end desc, day_start desc
     limit 1
  `;
  if (!latest) return { thin: false, inserted: [] as { rule: GscRule }[] };
  const before = previousWindow(latest.start as string, latest.end as string);
  const rows = (await sql`
    select query, page, clicks, impressions, position, day_end::text as "end"
      from gsc_query_snapshots
     where workspace_id = ${workspace}::uuid and site_url = ${site}
       and ((day_start = ${latest.start}::date and day_end = ${latest.end}::date)
         or (day_start = ${before.start}::date and day_end = ${before.end}::date))
  `) as (GscRow & { end: string })[];
  const current = rows.filter((row) => row.end === latest.end);
  const found = findGscOpportunities(current, rows.filter((row) => row.end === before.end));
  const inserted = found.length
    ? ((await sql`
        insert into gsc_opportunities (workspace_id, site_url, rule, query, page, evidence, score, created_day)
        select ${workspace}::uuid, ${site}, r.rule, r.query, r.page, r.evidence, r.score, ${day}::date
          from jsonb_to_recordset(${JSON.stringify(found)}::jsonb)
            as r(rule text, query text, page text, evidence jsonb, score real)
        on conflict (workspace_id, site_url, rule, query, page, created_day) do nothing
        returning rule
      `) as { rule: GscRule }[])
    : [];
  return { thin: isThinSite(current), inserted };
}
