import { eq, sql } from "drizzle-orm";

import { recordProviderUsage, toMicro } from "@/lib/billing/provider-usage";
import type { AdapterEnv } from "@/lib/env";
import { PaidCallDeniedError, type PaidCallGate } from "@/lib/providers/paid-call";

/**
 * Daily spend and call cap for live scans (issue #85). A call is reserved at its
 * estimate before it runs, so a capped call never reaches the provider. Days are
 * UTC. One scan per workspace runs at a time, which keeps reservations serial.
 */
export const DEFAULT_DAILY_CAP_USD = 0.25;
export const DEFAULT_DAILY_CALL_CAP = 100;

export type SpendEntry = { workspaceId: string; provider: string; action: string; estimateUsd: number };
export type SpendStore = {
  /** Records the reservation and returns its id, or null when either cap would be exceeded. */
  reserve(entry: SpendEntry, capUsd: number, capCalls: number): Promise<string | null>;
  /** Replaces the estimate with what the provider charged. */
  settle(id: string, costUsd: number): Promise<void>;
  denied(entry: SpendEntry): Promise<void>;
  /** Saves a settled call to the customer usage ledger. */
  bill?(id: string, entry: SpendEntry, costUsd: number): Promise<void>;
};

const positive = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return value?.trim() && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

export const neonSpendStore: SpendStore = {
  async reserve(entry, capUsd, capCalls) {
    const { getDb } = await import("@/lib/db/client");
    const meta = JSON.stringify({ provider: entry.provider, action: entry.action, costUsd: entry.estimateUsd });
    const result = await getDb().execute(sql`
      insert into usage_events (workspace_id, kind, meta)
      select ${entry.workspaceId}::uuid, 'scan_call', ${meta}::jsonb
      from (
        select count(*) as calls, coalesce(sum((meta->>'costUsd')::numeric), 0) as spent
        from usage_events
        where workspace_id = ${entry.workspaceId}::uuid and kind = 'scan_call'
          and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
      ) today
      where today.calls < ${capCalls} and today.spent + ${entry.estimateUsd}::numeric <= ${capUsd}::numeric
      returning id
    `);
    return (result.rows[0]?.id as string | undefined) ?? null;
  },
  async settle(id, costUsd) {
    const { getDb } = await import("@/lib/db/client");
    const { usageEvents } = await import("@/lib/db/schema");
    await getDb().update(usageEvents)
      .set({ meta: sql`jsonb_set(${usageEvents.meta}, '{costUsd}', ${JSON.stringify(costUsd)}::jsonb)` })
      .where(eq(usageEvents.id, id));
  },
  bill: (id, entry, costUsd) => recordProviderUsage({
    id: `event:${id}`, workspaceId: entry.workspaceId, via: "direct", provider: entry.provider, feature: entry.action,
    costMicro: toMicro(costUsd), chargedMicro: null,
  }),
  async denied(entry) {
    const { getDb } = await import("@/lib/db/client");
    const { usageEvents } = await import("@/lib/db/schema");
    await getDb().insert(usageEvents)
      .values({ workspaceId: entry.workspaceId, kind: "scan_call_denied", meta: { ...entry } });
  },
};

export function createDailyCapGate(
  workspaceId: string,
  env: AdapterEnv,
  store: SpendStore = neonSpendStore,
): { gate: PaidCallGate; spentUsd: () => number; capped: () => boolean } {
  const capUsd = positive(env.SCAN_DAILY_CAP_USD, DEFAULT_DAILY_CAP_USD);
  const capCalls = Math.floor(positive(env.SCAN_DAILY_CALL_CAP, DEFAULT_DAILY_CALL_CAP));
  let spent = 0;
  let capped = false;
  const gate: PaidCallGate = async (call, work) => {
    const entry = { workspaceId, provider: call.provider, action: call.action, estimateUsd: call.estimateUsd };
    const id = await store.reserve(entry, capUsd, capCalls);
    if (!id) {
      capped = true;
      await store.denied(entry);
      throw new PaidCallDeniedError(`daily cap reached for ${call.provider} ${call.action}`, call.provider);
    }
    // A failed call keeps its reservation: the provider may still have charged.
    spent += call.estimateUsd;
    const outcome = await work();
    if (outcome.costUsd !== undefined) {
      spent += outcome.costUsd - call.estimateUsd;
      await store.settle(id, outcome.costUsd);
      if (!outcome.recorded) await store.bill?.(id, entry, outcome.costUsd);
    }
    return outcome.value;
  };
  return { gate, spentUsd: () => spent, capped: () => capped };
}
