import { BUDGET_PROVIDERS, type BudgetProvider, type BudgetStore, type Charge, type Meter } from "./types";

/**
 * Daily limits set by Liam, except treg_paid (Exa and Crawl4AI), a starting value. Firecrawl is in credits, treg_free in requests
 * (10,500 a month over 31 days), the rest in USD.
 */
export const DAILY_LIMITS: Record<BudgetProvider, number> = {
  firecrawl: 500,
  treg_free: 338,
  treg_paid: 1,
  dataforseo: 2,
  anyapi: 0.6,
  neon_gateway: 7,
  cloudflare_gateway: 0.3,
};

const EPSILON = 1e-9;

/** The environment can lower a limit, never raise it. */
export function dailyLimit(
  provider: BudgetProvider,
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[`VANTAGE_BUDGET_${provider.toUpperCase()}`]?.trim();
  const value = Number(raw);
  return raw && Number.isFinite(value) && value >= 0
    ? Math.min(value, DAILY_LIMITS[provider])
    : DAILY_LIMITS[provider];
}

function assertUnits(units: number): void {
  if (!Number.isFinite(units) || units < 0) throw new Error("Invalid budget units");
}

export function createMeter(charges: readonly Charge[]): Meter {
  const held = new Map<BudgetProvider, number>();
  for (const { provider, units } of charges) held.set(provider, (held.get(provider) ?? 0) + units);
  const spent = new Map<BudgetProvider, number>();
  return {
    spend(provider, units) {
      assertUnits(units);
      const next = (spent.get(provider) ?? 0) + units;
      if (next > (held.get(provider) ?? 0) + EPSILON) {
        throw new Error(`Run would pass its ${provider} reservation`);
      }
      spent.set(provider, next);
    },
    used: () => Object.fromEntries(spent) as Partial<Record<BudgetProvider, number>>,
  };
}

export type BudgetedResult<T> =
  | { status: "done"; value: T; used: Partial<Record<BudgetProvider, number>> }
  | { status: "skipped_budget"; provider: BudgetProvider };

/** Reserve everything, then work. A denied provider means no provider is called. */
export async function withBudget<T>(
  store: BudgetStore,
  day: string,
  charges: readonly Charge[],
  work: (meter: Meter) => Promise<T>,
  env: Record<string, string | undefined> = process.env,
): Promise<BudgetedResult<T>> {
  for (const { provider, units } of charges) {
    assertUnits(units);
    if (!BUDGET_PROVIDERS.includes(provider)) throw new Error("Unknown budget provider");
  }
  const held: Charge[] = [];
  for (const charge of charges) {
    let reserved = false;
    try {
      reserved = await store.reserve(charge.provider, day, charge.units, dailyLimit(charge.provider, env));
    } finally {
      // Denied or failed: nothing will run, so give back what was held.
      if (!reserved) for (const taken of held) await store.adjust(taken.provider, day, -taken.units);
    }
    if (!reserved) {
      return { status: "skipped_budget", provider: charge.provider };
    }
    held.push(charge);
  }
  const meter = createMeter(charges);
  // If work throws, the reservation stays: the provider may still have charged.
  const value = await work(meter);
  const used = meter.used();
  const totals = new Map<BudgetProvider, number>();
  for (const { provider, units } of held) totals.set(provider, (totals.get(provider) ?? 0) + units);
  for (const [provider, reserved] of totals) {
    const delta = (used[provider] ?? 0) - reserved;
    if (Math.abs(delta) > EPSILON) await store.adjust(provider, day, delta);
  }
  return { status: "done", value, used };
}
