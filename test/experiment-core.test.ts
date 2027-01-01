import { afterEach, describe, expect, it, vi } from "vitest";
import { createMeter, dailyLimit, withBudget } from "@/lib/experiments/budget";
import { decideVerdict, promotionCandidate, type PromotionRun } from "@/lib/experiments/decision";
import { createTregClient } from "@/lib/treg/client";
import type { BudgetStore } from "@/lib/experiments/types";

afterEach(() => vi.useRealTimers());

const rule = { direction: "higher" as const, minN: 10, minDelta: 0.1 };

describe("decision rule", () => {
  it("wins only at or past the minimum improvement and sample size", () => {
    const at = (n: number, variant: number) =>
      decideVerdict(rule, { n, baseline: 0.5, variant, criticalRegressions: 0 });
    expect(at(10, 0.6)).toBe("win");
    expect(at(9, 0.9)).toBe("inconclusive");
    expect(at(10, 0.59)).toBe("inconclusive");
    expect(at(10, 0.4)).toBe("loss");
  });

  it("reads improvement downwards when lower is better", () => {
    const lower = { ...rule, direction: "lower" as const };
    expect(decideVerdict(lower, { n: 10, baseline: 0.5, variant: 0.3, criticalRegressions: 0 })).toBe("win");
    expect(decideVerdict(lower, { n: 10, baseline: 0.5, variant: 0.7, criticalRegressions: 0 })).toBe("loss");
  });

  it("calls any critical regression a loss, even on a tiny sample", () => {
    expect(decideVerdict(rule, { n: 1, baseline: 0.5, variant: 1, criticalRegressions: 1 })).toBe("loss");
  });

  it("stays inconclusive without both numbers", () => {
    expect(decideVerdict(rule, { n: 50, baseline: null, variant: 1, criticalRegressions: 0 })).toBe("inconclusive");
    expect(decideVerdict(rule, { n: 50, baseline: 0.2, variant: Number.NaN, criticalRegressions: 0 })).toBe("inconclusive");
  });
});

describe("promotion candidate", () => {
  const asOf = "2027-01-28";
  const ids = (from: number, count = 30) => Array.from({ length: count }, (_, i) => `item-${from + i}`);
  const run = (day: number, items: string[] | null, more: Partial<PromotionRun> = {}): PromotionRun => ({
    runDay: `2027-01-${String(day).padStart(2, "0")}`, verdict: "win", n: 30, criticalRegressions: 0, items, ...more,
  });
  const three = [run(20, ids(0)), run(21, ids(30)), run(22, ids(60))];
  const candidate = (history: PromotionRun[]) => promotionCandidate(history, 30, asOf);

  it("needs the last three runs on different data to all win", () => {
    expect(candidate(three)).toBe(true);
    expect(candidate(three.slice(1))).toBe(false);
    expect(candidate([...three, run(23, ids(90), { verdict: "inconclusive" })])).toBe(false);
  });

  it("does not count the same or a slowly growing dataset again", () => {
    expect(candidate([20, 21, 22].map((day) => run(day, ids(0))))).toBe(false);
    expect(candidate([run(20, ids(0, 40)), run(21, ids(0, 41)), run(22, ids(0, 42))])).toBe(false);
    // Four in five items must be new; three in five is not enough.
    expect(candidate([three[0]!, three[1]!, run(22, ids(48))])).toBe(false);
    expect(candidate([three[0]!, three[1]!, run(22, ids(54))])).toBe(true);
  });

  it("does not let a repeat of losing or undecided data turn into a win", () => {
    expect(candidate([run(19, ids(0), { verdict: "inconclusive" }), ...three])).toBe(false);
  });

  it("never counts a run that does not say which data it used", () => {
    expect(candidate(three.map((item) => ({ ...item, items: null })))).toBe(false);
    expect(candidate(three.map((item) => ({ ...item, items: [] })))).toBe(false);
  });

  it("starts again after an undecided run on new data, even on the day of a win", () => {
    expect(candidate([...three, run(22, ids(90), { verdict: "inconclusive" })])).toBe(false);
    expect(candidate([...three, run(22, ids(0), { verdict: "inconclusive" })])).toBe(true);
  });

  it("counts one run a day", () => {
    expect(candidate([three[0]!, three[1]!, { ...three[2]!, runDay: three[1]!.runDay }])).toBe(false);
  });

  it("starts again after any loss or critical regression, even on old data", () => {
    expect(candidate([three[0]!, three[1]!, run(21, ids(0), { verdict: "loss" }), three[2]!])).toBe(false);
    expect(candidate([...three, run(23, null, { verdict: "inconclusive", criticalRegressions: 1, n: 1 })])).toBe(false);
    expect(candidate([run(19, ids(200), { verdict: "loss" }), ...three])).toBe(true);
  });

  it("ignores runs too small to decide, so their data can still count later", () => {
    expect(candidate([run(19, ids(0, 10), { verdict: "inconclusive", n: 10 }), ...three])).toBe(true);
  });

  it("looks back 28 days", () => {
    expect(promotionCandidate(three, 30, "2027-02-16")).toBe(true);
    expect(promotionCandidate(three, 30, "2027-02-17")).toBe(false);
  });
});

function fakeStore(deny: string[] = []) {
  const log: string[] = [];
  const limits: number[] = [];
  const store: BudgetStore = {
    async reserve(provider, _day, units, limit) {
      limits.push(limit);
      if (deny.includes(provider)) return false;
      log.push(`reserve ${provider} ${units}`);
      return true;
    },
    async adjust(provider, _day, delta) {
      log.push(`adjust ${provider} ${Number(delta.toFixed(6))}`);
    },
  };
  return { store, log, limits };
}

describe("daily budget", () => {
  it("lets the environment lower a limit but never raise it", () => {
    expect(dailyLimit("neon_gateway", {})).toBe(7);
    expect(dailyLimit("neon_gateway", { VANTAGE_BUDGET_NEON_GATEWAY: "3" })).toBe(3);
    expect(dailyLimit("neon_gateway", { VANTAGE_BUDGET_NEON_GATEWAY: "30" })).toBe(7);
    expect(dailyLimit("neon_gateway", { VANTAGE_BUDGET_NEON_GATEWAY: "0" })).toBe(0);
    expect(dailyLimit("neon_gateway", { VANTAGE_BUDGET_NEON_GATEWAY: "-1" })).toBe(7);
  });

  it("never starts the work when one provider is out of budget, and releases the rest", async () => {
    const { store, log } = fakeStore(["anyapi"]);
    const work = vi.fn();
    const result = await withBudget(store, "2027-01-05", [
      { provider: "neon_gateway", units: 0.2 },
      { provider: "anyapi", units: 0.05 },
    ], work, {});
    expect(result).toEqual({ status: "skipped_budget", provider: "anyapi" });
    expect(work).not.toHaveBeenCalled();
    expect(log).toEqual(["reserve neon_gateway 0.2", "adjust neon_gateway -0.2"]);
  });

  it("releases what it held when a later reservation fails", async () => {
    const { store, log } = fakeStore();
    const reserve = store.reserve;
    store.reserve = async (provider, ...rest) => {
      if (provider === "anyapi") throw new Error("database down");
      return reserve(provider, ...rest);
    };
    const work = vi.fn();
    await expect(withBudget(store, "2027-01-05", [
      { provider: "neon_gateway", units: 0.2 },
      { provider: "anyapi", units: 0.05 },
    ], work, {})).rejects.toThrow("database down");
    expect(work).not.toHaveBeenCalled();
    expect(log).toEqual(["reserve neon_gateway 0.2", "adjust neon_gateway -0.2"]);
  });

  it("reserves against the day's limit, lowered by the environment", async () => {
    const { store, limits } = fakeStore();
    const charges = [{ provider: "neon_gateway" as const, units: 0.2 }];
    await withBudget(store, "2027-01-05", charges, async () => 1, {});
    await withBudget(store, "2027-01-05", charges, async () => 1, { VANTAGE_BUDGET_NEON_GATEWAY: "3" });
    expect(limits).toEqual([7, 3]);
  });

  it("settles to what was used", async () => {
    const { store, log } = fakeStore();
    const result = await withBudget(store, "2027-01-05", [{ provider: "neon_gateway", units: 0.2 }], async (meter) => {
      meter.spend("neon_gateway", 0.05);
      return "ok";
    }, {});
    expect(result).toEqual({ status: "done", value: "ok", used: { neon_gateway: 0.05 } });
    expect(log.at(-1)).toBe("adjust neon_gateway -0.15");
  });

  it("keeps the reservation when the work throws, because the provider may have charged", async () => {
    const { store, log } = fakeStore();
    await expect(withBudget(store, "2027-01-05", [{ provider: "neon_gateway", units: 0.2 }], async () => {
      throw new Error("provider down");
    }, {})).rejects.toThrow("provider down");
    expect(log).toEqual(["reserve neon_gateway 0.2"]);
  });

  it("rejects negative and non-finite charges", async () => {
    const { store } = fakeStore();
    for (const units of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(withBudget(store, "2027-01-05", [{ provider: "neon_gateway", units }], async () => 1, {})).rejects.toThrow();
    }
  });

  it("stops a run before it passes its own reservation", () => {
    const meter = createMeter([{ provider: "neon_gateway", units: 0.1 }]);
    meter.spend("neon_gateway", 0.1);
    expect(() => meter.spend("neon_gateway", 0.01)).toThrow("reservation");
    expect(() => meter.spend("dataforseo", 0.01)).toThrow("reservation");
    expect(meter.used()).toEqual({ neon_gateway: 0.1 });
  });
});

describe("treg client", () => {
  const ok = (body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status: 200, headers });

  it("always sends a cost cap and an idempotency key, and uses the free route by default", async () => {
    const fetcher = vi.fn(async () => ok({ hello: 1 }, { "X-Treg-Cost-Micro": "2500" }));
    const call = createTregClient({ token: "secret", fetcher });
    const result = await call({ endpoint: "crawl4ai.web.scrape", body: { url: "https://a.example" }, maxCostUsd: 0.01, idempotencyKey: "k1", customer: "internal", feature: "test" });
    expect(result).toEqual({ data: { hello: 1 }, costUsd: 0.0025, priced: true });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://treg.to/call/crawl4ai.web.scrape:free");
    const headers = new Headers(init.headers);
    expect(headers.get("X-Treg-Token")).toBe("secret");
    expect(headers.get("X-Treg-Route-Max-Cost")).toBe("0.01");
    expect(headers.get("Idempotency-Key")).toBe("k1");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("falls back to 30 seconds for a timeout it cannot use", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1_000]) {
      await createTregClient({ token: "t", fetcher: async () => ok({}), timeoutMs })({
        endpoint: "a.b", body: {}, maxCostUsd: 0.01, idempotencyKey: "k", customer: "internal", feature: "test",
      });
    }
    expect(timeout.mock.calls.flat()).toEqual([30_000, 30_000, 30_000, 30_000, 1_000]);
    timeout.mockRestore();
  });

  it("uses the paid route only when asked", async () => {
    const fetcher = vi.fn(async () => ok({}));
    await createTregClient({ token: "t", fetcher })({
      endpoint: "firecrawl.web.scrape", body: {}, maxCostUsd: 0.01, idempotencyKey: "k", customer: "internal", feature: "test", paid: true,
    });
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe("https://treg.to/call/firecrawl.web.scrape");
  });

  it("refuses a call with no positive cap before any request", async () => {
    const fetcher = vi.fn();
    const call = createTregClient({ token: "t", fetcher });
    for (const maxCostUsd of [0, -1, Number.NaN]) {
      await expect(call({ endpoint: "a.b", body: {}, maxCostUsd, idempotencyKey: "k", customer: "internal", feature: "test" })).rejects.toThrow("cost cap");
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reports the status only, never the provider body or the token", async () => {
    const fetcher = vi.fn(async () => new Response("secret-token leaked body", { status: 402 }));
    const error = await createTregClient({ token: "secret-token", fetcher })({
      endpoint: "a.b", body: {}, maxCostUsd: 0.01, idempotencyKey: "k", customer: "internal", feature: "test",
    }).catch((e: Error) => e);
    expect((error as Error).message).toBe("treg call failed (402)");
  });
});
