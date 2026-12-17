import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PricingPage from "@/app/pricing/page";
import { createCheckout, type BillingRouteDeps } from "@/lib/billing/routes";

const MONTHLY_ID = "11111111-1111-4111-8111-111111111111";
const YEARLY_ID = "22222222-2222-4222-8222-222222222222";

const ENV_KEYS = [
  "POLAR_CHECKOUT_ENABLED",
  "POLAR_ACCESS_TOKEN",
  "POLAR_WEBHOOK_SECRET",
  "POLAR_PRODUCT_PRO_MONTHLY",
  "POLAR_PRODUCT_PRO_YEARLY",
  "POLAR_SERVER",
] as const;
const ORIGINAL = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function setConfiguredEnv(overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}) {
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, {
    POLAR_CHECKOUT_ENABLED: "true",
    POLAR_ACCESS_TOKEN: "polar_oat_test",
    POLAR_WEBHOOK_SECRET: "whsec_dGVzdC1zZWNyZXQ=",
    POLAR_PRODUCT_PRO_MONTHLY: MONTHLY_ID,
    POLAR_PRODUCT_PRO_YEARLY: YEARLY_ID,
    ...overrides,
  });
}

function clearBillingEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

function checkoutRequest(plan: string): Request {
  return new Request("http://localhost/api/billing/checkout", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ plan }).toString(),
  });
}

function fakeDeps(overrides: Partial<BillingRouteDeps> = {}) {
  const createPolarCheckout = vi.fn(async (input: { productId: string }) => ({
    url: "https://sandbox.polar.sh/checkout/chk_1",
    amount: input.productId === YEARLY_ID ? 4800 : 1900,
    currency: "usd",
  }));
  const deps: BillingRouteDeps = {
    env: process.env,
    origin: () => "https://app.example",
    authorize: async () => ({
      userId: "user_1",
      workspaceId: "00000000-0000-4000-8000-000000000083",
      email: "founder@example.com",
    }),
    createPolarCheckout,
    ...overrides,
  };
  return {
    deps,
    createPolarCheckout: (overrides.createPolarCheckout ?? createPolarCheckout) as typeof createPolarCheckout,
  };
}

beforeEach(() => {
  setConfiguredEnv();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const original = ORIGINAL[key];
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
});

describe("POST /api/billing/checkout", () => {
  it("stays disabled by default and never calls Polar", async () => {
    clearBillingEnv();
    const { deps, createPolarCheckout } = fakeDeps();
    const res = await createCheckout(checkoutRequest("pro_monthly"), deps);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/pricing?error=checkout_disabled");
    expect(createPolarCheckout).not.toHaveBeenCalled();
  });

  it("redirects signed-out callers to sign in", async () => {
    const { deps, createPolarCheckout } = fakeDeps({ authorize: async () => null });
    const res = await createCheckout(checkoutRequest("pro_monthly"), deps);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/sign-in");
    expect(createPolarCheckout).not.toHaveBeenCalled();
  });

  it("rejects unknown plan keys", async () => {
    const { deps, createPolarCheckout } = fakeDeps();
    const res = await createCheckout(checkoutRequest("free_forever"), deps);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/pricing?error=unknown_plan");
    expect(createPolarCheckout).not.toHaveBeenCalled();
  });

  it("creates a checkout with the configured product and workspace external id", async () => {
    const { deps, createPolarCheckout } = fakeDeps();
    const res = await createCheckout(checkoutRequest("pro_yearly"), deps);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://sandbox.polar.sh/checkout/chk_1");
    expect(createPolarCheckout).toHaveBeenCalledTimes(1);
    expect(createPolarCheckout).toHaveBeenCalledWith(
      {
        productId: YEARLY_ID,
        externalCustomerId: "00000000-0000-4000-8000-000000000083",
        customerEmail: "founder@example.com",
        successUrl: "https://app.example/pricing?checkout=success&checkout_id={CHECKOUT_ID}",
        returnUrl: "https://app.example/pricing",
      },
      process.env,
    );
  });

  it("refuses a checkout whose returned amount does not match the visible price", async () => {
    const { deps, createPolarCheckout } = fakeDeps({
      createPolarCheckout: vi.fn(async () => ({
        url: "https://sandbox.polar.sh/checkout/chk_mismatch",
        amount: 2400,
        currency: "usd",
      })),
    });
    const res = await createCheckout(checkoutRequest("pro_monthly"), deps);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/pricing?error=price_mismatch");
    expect(createPolarCheckout).toHaveBeenCalledTimes(1);
  });

  it("refuses a checkout without a verifiable amount and handles Polar failures", async () => {
    const missingAmount = fakeDeps({
      createPolarCheckout: vi.fn(async () => ({
        url: "https://sandbox.polar.sh/checkout/chk_1",
        amount: null,
        currency: "usd",
      })),
    });
    expect((await createCheckout(checkoutRequest("pro_monthly"), missingAmount.deps)).headers.get("location")).toBe(
      "/pricing?error=price_mismatch",
    );

    const failed = fakeDeps({
      createPolarCheckout: vi.fn(async () => {
        throw new Error("polar unavailable");
      }),
    });
    const res = await createCheckout(checkoutRequest("pro_monthly"), failed.deps);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/pricing?error=checkout_failed");
  });
});

describe("pricing page", () => {
  it("shows the free-pilot copy with no checkout while checkout is disabled", () => {
    clearBillingEnv();
    const html = renderToStaticMarkup(createElement(PricingPage));
    expect(html).toContain("Free while we pilot.");
    expect(html).toContain("checkout is disabled");
    expect(html).not.toContain("/api/billing/checkout");
    expect(html).not.toContain("$19");
  });

  it("shows the configured plan prices and forms only when checkout is enabled", () => {
    setConfiguredEnv();
    const html = renderToStaticMarkup(createElement(PricingPage));
    expect(html).toContain("/api/billing/checkout");
    expect(html).toContain('name="plan" value="pro_monthly"');
    expect(html).toContain('name="plan" value="pro_yearly"');
    expect(html).toContain("$19");
    expect(html).toContain("$48");
    expect(html).toContain("Pro monthly");
    expect(html).toContain("Pro yearly");
  });
});
