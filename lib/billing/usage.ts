import { DEFAULT_LIMITS, METERED_KEYS, type Limits, type MeteredKey, type PlanId } from "./plans";
import { effectivePlan, getBillingStore, type BillingStore } from "./store";
import { neonUsageStore } from "./neon-usage";

export type UsageCharge = { key: MeteredKey; units: number };
export type MeteredUsage = Record<MeteredKey, number>;

export type UsageExceeded = { key: MeteredKey; used: number; limit: number };

export type UsageConsumeResult =
  | { allowed: true }
  | { allowed: false; exceeded: UsageExceeded[] };

export interface UsageStore {
  consume(
    workspaceId: string,
    charges: UsageCharge[],
    limits: Limits,
    now: Date,
  ): Promise<UsageConsumeResult>;
  read(workspaceId: string, now: Date): Promise<MeteredUsage>;
}

export type ConsumeDeps = {
  usageStore?: UsageStore;
  billingStore?: BillingStore;
  resolveManualPlan?: (workspaceId: string) => Promise<string | null | undefined>;
  now?: Date;
};

const META: Record<
  MeteredKey,
  { field: "scoredLeads" | "deepSearches" | "seoCredits" | "seoQuestions"; window: "day" | "month" }
> = {
  scored_leads_per_day: { field: "scoredLeads", window: "day" },
  deep_searches_per_month: { field: "deepSearches", window: "month" },
  seo_credits_per_month: { field: "seoCredits", window: "month" },
  seo_questions_per_month: { field: "seoQuestions", window: "month" },
};

type UsageRow = {
  scoredLeads: number;
  deepSearches: number;
  seoCredits: number;
  seoQuestions: number;
};

const ZERO_ROW: UsageRow = {
  scoredLeads: 0,
  deepSearches: 0,
  seoCredits: 0,
  seoQuestions: 0,
};

export function usagePeriod(key: MeteredKey, now: Date): string {
  const iso = now.toISOString();
  return META[key].window === "day" ? iso.slice(0, 10) : `${iso.slice(0, 7)}-01`;
}

function safeLimit(limit: number): number {
  return Math.max(0, Math.floor(limit));
}

export class PlanLimitError extends Error {
  readonly code = "plan_limit_exceeded";
  constructor(
    readonly key: MeteredKey,
    readonly limit: number,
    readonly used: number,
    message?: string,
  ) {
    super(message ?? `Plan limit exceeded for ${key}: ${used}/${limit}`);
    this.name = "PlanLimitError";
  }
}

const memoryRows = new Map<string, UsageRow>();

function rowKey(workspaceId: string, period: string): string {
  return `${workspaceId}\u0000${period}`;
}

export function resetMemoryUsageStore(): void {
  memoryRows.clear();
}

export const memoryUsageStore: UsageStore = {
  async consume(workspaceId, charges, limits, now) {
    // No await inside: the check and all writes run in one JS turn, so
    // concurrent callers cannot interleave between the guard and update.
    const touched = new Map<string, UsageRow>();
    const exceeded: UsageExceeded[] = [];

    for (const charge of charges) {
      const meta = META[charge.key];
      const period = usagePeriod(charge.key, now);
      const key = rowKey(workspaceId, period);
      const row = touched.get(key) ?? { ...(memoryRows.get(key) ?? ZERO_ROW) };
      row[meta.field] += charge.units;
      const limit = safeLimit(limits[charge.key]);
      if (row[meta.field] > limit) {
        exceeded.push({ key: charge.key, used: row[meta.field], limit });
      }
      touched.set(key, row);
    }

    if (exceeded.length > 0) return { allowed: false, exceeded };
    for (const [key, row] of touched) memoryRows.set(key, row);
    return { allowed: true };
  },

  async read(workspaceId, now) {
    const day = memoryRows.get(rowKey(workspaceId, usagePeriod("scored_leads_per_day", now))) ?? ZERO_ROW;
    const month = memoryRows.get(rowKey(workspaceId, usagePeriod("deep_searches_per_month", now))) ?? ZERO_ROW;
    return {
      scored_leads_per_day: day.scoredLeads,
      deep_searches_per_month: month.deepSearches,
      seo_credits_per_month: month.seoCredits,
      seo_questions_per_month: month.seoQuestions,
    };
  },
};

export function getUsageStore(): UsageStore {
  return process.env.VANTAGE_BACKEND === "memory"
    ? memoryUsageStore
    : neonUsageStore;
}

async function defaultResolveManualPlan(
  workspaceId: string,
): Promise<string | null | undefined> {
  const [{ eq }, { getDb }, { workspaces }] = await Promise.all([
    import("drizzle-orm"),
    import("@/lib/db/client"),
    import("@/lib/db/schema"),
  ]);
  const [row] = await getDb()
    .select({ plan: workspaces.plan })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return row?.plan;
}

function normalizeCharges(charges: UsageCharge[]): UsageCharge[] {
  const merged = new Map<MeteredKey, number>();
  for (const charge of charges) {
    if (!(METERED_KEYS as readonly string[]).includes(charge.key)) {
      throw new Error(`Unknown metered key: ${String(charge.key)}`);
    }
    if (!Number.isInteger(charge.units) || charge.units < 1) {
      throw new Error("charge units must be a positive integer");
    }
    merged.set(charge.key, (merged.get(charge.key) ?? 0) + charge.units);
  }
  return [...merged].map(([key, units]) => ({ key, units }));
}

/**
 * Atomically consume one or more metered buckets against the workspace's
 * effective plan. All buckets commit together or none do, and the charge is
 * intended to run before a provider call so a denied call never spends.
 */
export async function consumeCharges(
  workspaceId: string,
  charges: UsageCharge[],
  deps: ConsumeDeps = {},
): Promise<void> {
  const normalized = normalizeCharges(charges);
  if (normalized.length === 0) return;

  const now = deps.now ?? new Date();
  const billingStore = deps.billingStore ?? getBillingStore();
  const manualPlan = deps.resolveManualPlan
    ? await deps.resolveManualPlan(workspaceId)
    : await defaultResolveManualPlan(workspaceId);
  const subscriptions = await billingStore.listSubscriptions(workspaceId);
  const plan: PlanId = effectivePlan(manualPlan, subscriptions, now);
  const limits = DEFAULT_LIMITS[plan];
  const store = deps.usageStore ?? getUsageStore();
  const result = await store.consume(workspaceId, normalized, limits, now);
  if (!result.allowed) {
    const first = result.exceeded[0];
    if (!first) throw new Error("Usage denied without an exceeded bucket");
    throw new PlanLimitError(first.key, first.limit, first.used);
  }
}

export async function readUsage(
  workspaceId: string,
  deps: Pick<ConsumeDeps, "usageStore" | "now"> = {},
): Promise<MeteredUsage> {
  const store = deps.usageStore ?? getUsageStore();
  return store.read(workspaceId, deps.now ?? new Date());
}
