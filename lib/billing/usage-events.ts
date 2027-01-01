import { billingServer } from "./plans";

export type UnbilledUsage = {
  id: string; workspaceId: string; feature: string; provider: string; costMicro: number; createdAt: string;
};
export type UsageBillingStore = {
  /** Oldest first: calls made for a paying customer, none from before `since`. */
  unbilled(limit: number, since: Date): Promise<UnbilledUsage[]>;
  markBilled(ids: string[]): Promise<void>;
};
type Env = Record<string, string | undefined>;

const BATCH = 100;
const MAX_BATCHES = 20;

/**
 * When usage billing starts, or null while it is off. An exact opt-in like
 * checkout, plus a start date, so switching it on never charges for the past.
 */
export function usageBillingStart(env: Env): Date | null {
  if (env.POLAR_USAGE_BILLING_ENABLED !== "true" || !env.POLAR_ACCESS_TOKEN?.trim()) return null;
  // Strict, because Date reads "0" as the year 2000, which would bill everything held.
  const value = env.POLAR_USAGE_BILLING_START?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z)?$/.test(value)) return null;
  const start = new Date(value);
  return Number.isFinite(start.getTime()) && start.toISOString().startsWith(value.slice(0, 10)) ? start : null;
}

/**
 * Sends each paid call to Polar as one `provider_usage` event. We send what the
 * call cost us; the price and any included amount live in the Polar meter.
 * Polar drops a repeated `external_id`, so a crash before `markBilled` is safe.
 */
export async function runUsageBilling({ env, store, fetcher = fetch }: {
  env: Env; store: UsageBillingStore; fetcher?: typeof fetch;
}): Promise<{ status: "off" | "sent"; sent: number }> {
  const since = usageBillingStart(env);
  if (!since) return { status: "off", sent: 0 };
  const base = billingServer(env) === "production" ? "https://api.polar.sh" : "https://sandbox-api.polar.sh";
  let sent = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const rows = await store.unbilled(BATCH, since);
    if (!rows.length) break;
    const response = await fetcher(`${base}/v1/events/ingest`, {
      method: "POST",
      redirect: "manual",
      headers: {
        authorization: `Bearer ${env.POLAR_ACCESS_TOKEN!.trim()}`,
        "content-type": "application/json",
        "polar-version": "2026-10",
      },
      body: JSON.stringify({
        events: rows.map((row) => ({
          name: "provider_usage",
          external_id: row.id,
          external_customer_id: row.workspaceId,
          timestamp: row.createdAt,
          metadata: { cost_micro: row.costMicro, calls: 1, feature: row.feature, provider: row.provider },
        })),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Polar usage events failed (${response.status})`);
    await store.markBilled(rows.map((row) => row.id));
    sent += rows.length;
  }
  return { status: "sent", sent };
}
