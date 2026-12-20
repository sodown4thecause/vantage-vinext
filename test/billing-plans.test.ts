import { describe, expect, it } from "vitest";

import {
  BILLING_PLANS,
  DEFAULT_LIMITS,
  METERED_KEYS,
  billingConfig,
  billingServer,
  checkoutEnabled,
  isConfiguredProductId,
  planForProduct,
  visiblePlans,
} from "@/lib/billing/plans";

const MONTHLY_ID = "11111111-1111-4111-8111-111111111111";
const YEARLY_ID = "22222222-2222-4222-8222-222222222222";

function configuredEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    POLAR_CHECKOUT_ENABLED: "true",
    POLAR_ACCESS_TOKEN: "polar_oat_test",
    POLAR_WEBHOOK_SECRET: "whsec_dGVzdC1zZWNyZXQ=",
    POLAR_PRODUCT_PRO_MONTHLY: MONTHLY_ID,
    POLAR_PRODUCT_PRO_YEARLY: YEARLY_ID,
    ...overrides,
  } satisfies Record<string, string | undefined>;
}

describe("billing plan catalog", () => {
  it("defines free and pro limits in one server-side table", () => {
    expect(DEFAULT_LIMITS.free.projects).toBe(1);
    expect(DEFAULT_LIMITS.free.scored_leads_per_day).toBe(20);
    expect(DEFAULT_LIMITS.free.deep_searches_per_month).toBe(0);
    expect(DEFAULT_LIMITS.pro.projects).toBe(3);
    expect(DEFAULT_LIMITS.pro.scored_leads_per_day).toBe(100);
    expect(METERED_KEYS).toEqual([
      "scored_leads_per_day",
      "deep_searches_per_month",
      "seo_credits_per_month",
      "seo_questions_per_month",
    ]);
  });

  it("accepts only UUID product ids, never placeholder strings", () => {
    expect(isConfiguredProductId(MONTHLY_ID)).toBe(true);
    expect(isConfiguredProductId("REPLACE_WITH_SANDBOX_ID")).toBe(false);
    expect(isConfiguredProductId("")).toBe(false);
  });

  it("defaults to the Polar sandbox unless POLAR_SERVER is exactly production", () => {
    expect(billingServer({})).toBe("sandbox");
    expect(billingServer({ POLAR_SERVER: "sandbox" })).toBe("sandbox");
    expect(billingServer({ POLAR_SERVER: "Production" })).toBe("sandbox");
    expect(billingServer({ POLAR_SERVER: "production" })).toBe("production");
  });

  it("keeps checkout deliberately disabled until every required value is configured", () => {
    expect(checkoutEnabled({})).toBe(false);
    expect(visiblePlans({})).toEqual([]);
    expect(checkoutEnabled({ POLAR_CHECKOUT_ENABLED: "1" })).toBe(false);
    expect(checkoutEnabled(configuredEnv({ POLAR_CHECKOUT_ENABLED: undefined }))).toBe(false);
    expect(checkoutEnabled(configuredEnv({ POLAR_ACCESS_TOKEN: undefined }))).toBe(false);
    expect(checkoutEnabled(configuredEnv({ POLAR_WEBHOOK_SECRET: undefined }))).toBe(false);
    expect(checkoutEnabled(configuredEnv({ POLAR_PRODUCT_PRO_MONTHLY: "REPLACE_ME" }))).toBe(false);
    expect(checkoutEnabled(configuredEnv({ POLAR_PRODUCT_PRO_YEARLY: undefined }))).toBe(false);
    expect(checkoutEnabled(configuredEnv())).toBe(true);
  });

  it("exposes the published prices from the same definition checkout uses", () => {
    const env = configuredEnv();
    const plans = visiblePlans(env);
    expect(plans).toHaveLength(2);

    const monthly = plans.find((plan) => plan.key === "pro_monthly");
    expect(monthly).toMatchObject({
      name: "Pro monthly",
      interval: "month",
      amountCents: 1900,
      priceLabel: "$19",
      currency: "USD",
      productId: MONTHLY_ID,
    });
    const yearly = plans.find((plan) => plan.key === "pro_yearly");
    expect(yearly).toMatchObject({
      name: "Pro yearly",
      interval: "year",
      amountCents: 4800,
      priceLabel: "$48",
      currency: "USD",
      productId: YEARLY_ID,
    });

    for (const plan of plans) {
      expect(plan.priceLabel).toBe(`$${plan.amountCents / 100}`);
    }
    expect(BILLING_PLANS.map((plan) => plan.key)).toEqual(["pro_monthly", "pro_yearly"]);
  });

  it("maps configured Polar product ids back to plans even when checkout is off", () => {
    const env = configuredEnv({ POLAR_CHECKOUT_ENABLED: "false" });
    expect(planForProduct(MONTHLY_ID, env)?.key).toBe("pro_monthly");
    expect(planForProduct(YEARLY_ID, env)?.key).toBe("pro_yearly");
    expect(planForProduct("33333333-3333-4333-8333-333333333333", env)).toBeUndefined();
    expect(planForProduct(MONTHLY_ID, {})).toBeUndefined();
  });

  it("reports the billing server and checkout state without leaking config", () => {
    const config = billingConfig(configuredEnv({ POLAR_SERVER: "production" }));
    expect(config).toMatchObject({ server: "production", checkoutEnabled: true });
    expect(JSON.stringify(config)).not.toContain("polar_oat_test");
    expect(JSON.stringify(config)).not.toContain("whsec_");
  });
});
