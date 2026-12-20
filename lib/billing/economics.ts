/**
 * Seat economics from measured price and provider-cost inputs. Kept separate
 * from BILLING_PLANS so no invented cost numbers enter production config:
 * plug in measured p50/p95 monthly provider cost before claiming margin.
 */
export type SeatEconomicsInput = {
  monthlyPriceCents: number;
  annualPriceCents: number;
  providerCostMonthlyP50Cents: number;
  providerCostMonthlyP95Cents: number;
};

export type SeatEconomics = {
  monthly: {
    revenueCents: number;
    netAtP50Cents: number;
    netAtP95Cents: number;
  };
  annual: {
    revenueCents: number;
    monthlyEquivalentRevenueCents: number;
    netAtP50Cents: number;
    netAtP95Cents: number;
  };
  annualUnprofitableAtP95: boolean;
};

export function seatEconomics(input: SeatEconomicsInput): SeatEconomics {
  const values = [
    input.monthlyPriceCents,
    input.annualPriceCents,
    input.providerCostMonthlyP50Cents,
    input.providerCostMonthlyP95Cents,
  ];
  if (values.some((value) => !Number.isFinite(value))) {
    throw new Error("seat economics inputs must be finite");
  }
  if (values.some((value) => value < 0)) {
    throw new Error("seat economics inputs must be non-negative");
  }

  const p50 = input.providerCostMonthlyP50Cents;
  const p95 = input.providerCostMonthlyP95Cents;
  const annualNetP50 = input.annualPriceCents - p50 * 12;
  const annualNetP95 = input.annualPriceCents - p95 * 12;

  return {
    monthly: {
      revenueCents: input.monthlyPriceCents,
      netAtP50Cents: input.monthlyPriceCents - p50,
      netAtP95Cents: input.monthlyPriceCents - p95,
    },
    annual: {
      revenueCents: input.annualPriceCents,
      monthlyEquivalentRevenueCents: Math.round(input.annualPriceCents / 12),
      netAtP50Cents: annualNetP50,
      netAtP95Cents: annualNetP95,
    },
    annualUnprofitableAtP95: annualNetP95 < 0,
  };
}
