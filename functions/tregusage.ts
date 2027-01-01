import { neon } from "@neondatabase/serverless";

import { runUsageBilling, usageBillingStart, type UnbilledUsage } from "@/lib/billing/usage-events";
import { INTERNAL_CUSTOMER } from "@/lib/treg/client";
import { reconcileTreg } from "@/lib/treg/reconcile";
import { scheduled } from "./schedule";

const DAYS = 30;

/**
 * Daily: checks our usage ledger against treg's own charges, then sends new
 * usage of paying customers to Polar when usage billing is switched on. Returns
 * counts and amounts only.
 */
export default scheduled("treg-usage", async () => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Missing treg usage configuration");
  const sql = neon(url);

  const token = process.env.TREG_TOKEN?.trim();
  const orgId = process.env.TREG_ORG_ID?.trim();
  let treg: Record<string, unknown> & { ok: boolean } = { ok: true, status: "no_data" };
  if (token && orgId) {
    try {
      // Two extra days on our side, so a call near the edge of treg's window is not reported missing.
      const rows = await sql`
        select coalesce(workspace_id::text, ${INTERNAL_CUSTOMER}) as customer, sum(coalesce(charged_micro, 0)) as charged
          from provider_usage
         where via = 'treg' and created_at >= now() - make_interval(days => ${DAYS + 2})
         group by 1
      `;
      treg = await reconcileTreg({
        token, orgId, days: DAYS, ledger: new Map(rows.map((row) => [String(row.customer), Number(row.charged)])),
      });
    } catch {
      // A treg outage must not hold back billing. No detail: a database error can hold credentials.
      treg = { ok: false, status: "failed" };
    }
  }

  if (usageBillingStart(process.env)) {
    // Trial usage is free. Closing it here keeps it from being billed when the trial converts.
    await sql`
      update provider_usage u set billed_at = now()
        from billing_subscriptions s
       where u.billed_at is null and s.workspace_id = u.workspace_id and s.status = 'trialing' and s.created_at <= u.created_at
    `;
  }
  const billing = await runUsageBilling({
    env: process.env,
    store: {
      // Paying customers only, and only what they used after they subscribed.
      unbilled: async (limit, since) => (await sql`
        select u.id, u.workspace_id as "workspaceId", u.feature, u.provider, u.cost_micro as "costMicro", u.created_at as "createdAt"
          from provider_usage u
         where u.billed_at is null and u.cost_micro > 0 and u.created_at >= ${since.toISOString()}::timestamptz
           and exists (
             select 1 from billing_subscriptions s
              where s.workspace_id = u.workspace_id and s.plan = 'pro' and s.status in ('active', 'past_due')
                and u.created_at >= greatest(s.created_at, s.trial_end)
                and (s.ended_at is null or u.created_at < s.ended_at)
           )
         order by u.created_at, u.id
         limit ${limit}
      `).map((row): UnbilledUsage => ({
        id: String(row.id), workspaceId: String(row.workspaceId), feature: String(row.feature), provider: String(row.provider),
        costMicro: Number(row.costMicro), createdAt: new Date(row.createdAt as string).toISOString(),
      })),
      markBilled: async (ids) => {
        await sql`update provider_usage set billed_at = now() where id = any(${ids}::text[]) and billed_at is null`;
      },
    },
  });
  return { ok: treg.ok, treg, billing };
});
