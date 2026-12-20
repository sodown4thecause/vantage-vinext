import { describe, expect, it } from "vitest";

import { seatEconomics } from "@/lib/billing/economics";

describe("seat economics", () => {
  it("models monthly and annual net revenue at p50 and p95 provider cost", () => {
    const result = seatEconomics({
      monthlyPriceCents: 1900,
      annualPriceCents: 4800,
      providerCostMonthlyP50Cents: 100,
      providerCostMonthlyP95Cents: 300,
    });
    expect(result.monthly).toMatchObject({
      revenueCents: 1900,
      netAtP50Cents: 1800,
      netAtP95Cents: 1600,
    });
    expect(result.annual).toMatchObject({
      revenueCents: 4800,
      monthlyEquivalentRevenueCents: 400,
      netAtP50Cents: 3600,
      netAtP95Cents: 1200,
    });
    expect(result.annualUnprofitableAtP95).toBe(false);
  });

  it("flags an annual seat as unprofitable when p95 cost exceeds the annual price", () => {
    const result = seatEconomics({
      monthlyPriceCents: 1900,
      annualPriceCents: 4800,
      providerCostMonthlyP50Cents: 200,
      providerCostMonthlyP95Cents: 500,
    });
    expect(result.annual.netAtP95Cents).toBe(-1200);
    expect(result.annualUnprofitableAtP95).toBe(true);
  });

  it("rejects negative or non-finite inputs", () => {
    expect(() =>
      seatEconomics({
        monthlyPriceCents: -1,
        annualPriceCents: 4800,
        providerCostMonthlyP50Cents: 0,
        providerCostMonthlyP95Cents: 0,
      }),
    ).toThrow(/non-negative/);
    expect(() =>
      seatEconomics({
        monthlyPriceCents: 1900,
        annualPriceCents: 4800,
        providerCostMonthlyP50Cents: Number.NaN,
        providerCostMonthlyP95Cents: 0,
      }),
    ).toThrow(/finite/);
  });
});
