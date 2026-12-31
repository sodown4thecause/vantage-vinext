import { and, eq, gte, sql } from "drizzle-orm";

/** What one paid provider call cost, and which customer it was for. Amounts and labels only. */
export type ProviderUsage = {
  id: string;
  /** Null for our own shared research. */
  workspaceId: string | null;
  via: "treg" | "direct";
  provider: string;
  feature: string;
  costMicro: number;
  /** What treg took from its balance; null when our own key was used. */
  chargedMicro: number | null;
};

export type RecordProviderUsage = (usage: ProviderUsage) => Promise<void>;

export const toMicro = (usd: number): number => Math.round(usd * 1_000_000);

export const insertProviderUsage: RecordProviderUsage = async (usage) => {
  const { getDb } = await import("@/lib/db/client");
  const { providerUsage } = await import("@/lib/db/schema");
  await getDb().insert(providerUsage).values(usage).onConflictDoNothing();
};

/**
 * The money is already spent when this runs, so a failed save never fails the
 * caller. The log line keeps the id, and the daily treg check finds the gap.
 */
export async function recordProviderUsage(usage: ProviderUsage, save: RecordProviderUsage = insertProviderUsage): Promise<void> {
  try {
    await save(usage);
  } catch {
    console.error("provider_usage_not_recorded", { id: usage.id, feature: usage.feature, costMicro: usage.costMicro });
  }
}

export type UsageLine = { feature: string; provider: string; calls: number; costUsd: number };

/** One workspace's paid calls since the start of the UTC month, dearest first. */
export async function monthlyUsage(workspaceId: string, now = new Date()): Promise<UsageLine[]> {
  const { getDb } = await import("@/lib/db/client");
  const { providerUsage } = await import("@/lib/db/schema");
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const cost = sql<string>`sum(${providerUsage.costMicro})`;
  const rows = await getDb()
    .select({ feature: providerUsage.feature, provider: providerUsage.provider, calls: sql<string>`count(*)`, costMicro: cost })
    .from(providerUsage)
    .where(and(eq(providerUsage.workspaceId, workspaceId), gte(providerUsage.createdAt, start)))
    .groupBy(providerUsage.feature, providerUsage.provider)
    .orderBy(sql`${cost} desc`);
  return rows.map((row) => ({ feature: row.feature, provider: row.provider, calls: Number(row.calls), costUsd: Number(row.costMicro) / 1_000_000 }));
}
