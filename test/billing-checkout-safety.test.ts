import { afterEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/pg-proxy";

const queries: string[] = [];
vi.mock("@/lib/db/client", () => ({
  getDb: () => drizzle(async (text: string) => {
    queries.push(text);
    return { rows: [{ written: 1, allowed: true }] };
  }),
  hasDatabaseUrl: () => true,
}));

import { neonUsageStore } from "@/lib/billing/neon-usage";
import { DEFAULT_LIMITS, planForProduct } from "@/lib/billing/plans";
import { createPolarCheckout } from "@/lib/billing/polar";
import { createCheckout } from "@/lib/billing/routes";

const MONTHLY = "aaaaaaaa-1111-4111-8111-111111111111";
const WORKSPACE = "00000000-0000-4000-8000-000000000083";
const env = {
  POLAR_CHECKOUT_ENABLED: "true",
  POLAR_ACCESS_TOKEN: "test-token",
  POLAR_WEBHOOK_SECRET: "test-secret",
  POLAR_PRODUCT_PRO_MONTHLY: MONTHLY,
  POLAR_PRODUCT_PRO_YEARLY: "22222222-2222-4222-8222-222222222222",
};

afterEach(() => vi.unstubAllGlobals());

describe("checkout", () => {
  const checkout = (currency: string | null) => createCheckout(
    new Request("http://localhost/api/billing/checkout", { method: "POST", body: new URLSearchParams({ plan: "pro_monthly" }) }),
    {
      env,
      origin: () => "https://app.example",
      authorize: async () => ({ userId: "u", workspaceId: WORKSPACE, email: null }),
      createPolarCheckout: async () => ({ url: "https://sandbox.polar.sh/c", amount: 1900, currency }),
    },
  );

  it("refuses a price whose currency is missing", async () => {
    expect((await checkout(null)).headers.get("location")).toBe("/pricing?error=price_mismatch");
    expect((await checkout("usd")).headers.get("location")).toBe("https://sandbox.polar.sh/c");
  });

  it("does not follow redirects or wait for ever", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ url: "https://sandbox.polar.sh/c", amount: 1900, currency: "usd" }));
    vi.stubGlobal("fetch", fetchMock);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await createPolarCheckout({ productId: MONTHLY, externalCustomerId: WORKSPACE, successUrl: "https://a.example", returnUrl: "https://a.example" } as never, env);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: "manual", signal: timeout.mock.results[0]!.value });
    expect(timeout).toHaveBeenCalledWith(15_000);
  });

  it("matches a product id whatever its letter case", () => {
    expect(planForProduct(MONTHLY, { ...env, POLAR_PRODUCT_PRO_MONTHLY: MONTHLY.toUpperCase() })?.key).toBe("pro_monthly");
  });
});

describe("usage on Postgres", () => {
  // test/usage-neon-store.test.ts runs the statement for real; this catches it without a database.
  it("names the requested columns on the CTE, because Postgres refuses an alias after VALUES there", async () => {
    await neonUsageStore.consume(WORKSPACE, [{ key: "scored_leads_per_day", units: 1 }], DEFAULT_LIMITS.free, new Date("2027-01-01T12:00:00Z"));
    expect(queries[0]).toMatch(/with req\(period, scored_leads, deep_searches, seo_credits, seo_questions\) as \(values \(/);
    expect(queries[0]).not.toMatch(/\) as req\(/);
  });
});
