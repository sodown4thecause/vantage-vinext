import { and, eq, gte, sql } from "drizzle-orm";

import type { AdapterEnv } from "@/lib/env";
import { getDb } from "@/lib/db/client";
import { usageEvents } from "@/lib/db/schema";

import type { SeoCapabilityId } from "./types";

export const DATAFORSEO_USAGE_KIND = "dataforseo.usage";
const CAP_ENV = "VANTAGE_DATAFORSEO_DAILY_CAP_USD";
const CAP_ERROR = `${CAP_ENV} must be a positive number`;
const BUDGET_ERROR = "DataForSEO daily cap exceeded";
const FLOAT_EPSILON = 1e-9;

export type DataForSeoUsageEvent = {
  workspaceId: string;
  kind: typeof DATAFORSEO_USAGE_KIND;
  meta: {
    provider: "dataforseo";
    capability: SeoCapabilityId;
    estimateUsd: number;
    costUsd: number;
  };
};

export type DataForSeoUsageDeps = {
  env?: AdapterEnv;
  spentTodayUsd?: (workspaceId: string) => Promise<number> | number;
  now?: () => Date;
  record?: (event: DataForSeoUsageEvent) => Promise<void> | void;
};

export type RecordDataForSeoUsageInput = {
  capability: SeoCapabilityId;
  estimateUsd: number;
  costUsd: number;
};

export function resolveDataForSeoDailyCapUsd(
  env: AdapterEnv = process.env,
): number {
  const raw = env[CAP_ENV];
  if (raw === undefined) throw new Error(CAP_ERROR);
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(CAP_ERROR);
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) throw new Error(CAP_ERROR);
  return value;
}

async function defaultSpentTodayUsd(
  workspaceId: string,
  now: () => Date,
): Promise<number> {
  const current = now();
  const dayStart = new Date(
    Date.UTC(
      current.getUTCFullYear(),
      current.getUTCMonth(),
      current.getUTCDate(),
    ),
  );
  const [row] = await getDb()
    .select({
      total: sql<string | number>`coalesce(sum((${usageEvents.meta}->>'costUsd')::numeric), 0)`,
    })
    .from(usageEvents)
    .where(
      and(
        eq(usageEvents.workspaceId, workspaceId),
        eq(usageEvents.kind, DATAFORSEO_USAGE_KIND),
        gte(usageEvents.createdAt, dayStart),
      ),
    );
  // NON-finite sums are passed through so assertDataForSeoBudget fails closed.
  return Number(row?.total ?? 0);
}

export async function assertDataForSeoBudget(
  workspaceId: string,
  estimateUsd: number,
  deps: DataForSeoUsageDeps = {},
): Promise<void> {
  const cap = resolveDataForSeoDailyCapUsd(deps.env);
  if (!Number.isFinite(estimateUsd) || estimateUsd < 0) {
    throw new Error("DataForSEO estimate must be a non-negative number");
  }
  const spent = deps.spentTodayUsd
    ? await deps.spentTodayUsd(workspaceId)
    : await defaultSpentTodayUsd(workspaceId, deps.now ?? (() => new Date()));

  if (
    !Number.isFinite(spent) ||
    spent < 0 ||
    spent + estimateUsd > cap + FLOAT_EPSILON
  ) {
    throw new Error(BUDGET_ERROR);
  }
}

export async function recordDataForSeoUsage(
  workspaceId: string,
  input: RecordDataForSeoUsageInput,
  deps: DataForSeoUsageDeps = {},
): Promise<void> {
  const event: DataForSeoUsageEvent = {
    workspaceId,
    kind: DATAFORSEO_USAGE_KIND,
    meta: {
      provider: "dataforseo",
      capability: input.capability,
      estimateUsd: input.estimateUsd,
      costUsd: input.costUsd,
    },
  };

  if (deps.record) {
    await deps.record(event);
    return;
  }

  await getDb().insert(usageEvents).values({
    workspaceId,
    kind: event.kind,
    meta: event.meta,
  });
}
