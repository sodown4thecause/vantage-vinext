import { billingServer } from "./plans";
import type { PolarCheckoutInput, PolarCheckoutResult } from "./routes";

type Env = Record<string, string | undefined>;

/**
 * Minimal Polar REST call for checkout creation (no SDK dependency added).
 * Tests inject a fake through BillingRouteDeps; this default only runs when a
 * deployment explicitly enables checkout with valid credentials.
 */
export async function createPolarCheckout(
  input: PolarCheckoutInput,
  env: Env,
): Promise<PolarCheckoutResult> {
  const token = env.POLAR_ACCESS_TOKEN?.trim();
  if (!token) throw new Error("Polar access token is not configured");
  const base =
    billingServer(env) === "production"
      ? "https://api.polar.sh"
      : "https://sandbox-api.polar.sh";
  const response = await fetch(`${base}/v1/checkouts/`, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      products: [input.productId],
      external_customer_id: input.externalCustomerId,
      ...(input.customerEmail ? { customer_email: input.customerEmail } : {}),
      success_url: input.successUrl,
      return_url: input.returnUrl,
    }),
  });
  if (!response.ok) {
    throw new Error(`Polar checkout failed (${response.status})`);
  }
  const data = (await response.json()) as Record<string, unknown>;
  if (typeof data.url !== "string") {
    throw new Error("Polar checkout response missing url");
  }
  const amount =
    typeof data.amount === "number"
      ? data.amount
      : typeof data.total_amount === "number"
        ? data.total_amount
        : null;
  return {
    url: data.url,
    amount,
    currency: typeof data.currency === "string" ? data.currency : null,
  };
}
