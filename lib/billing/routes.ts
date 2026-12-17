import { checkoutEnabled, visiblePlans } from "./plans";

type Env = Record<string, string | undefined>;

export type PolarCheckoutInput = {
  productId: string;
  externalCustomerId: string;
  customerEmail?: string | null;
  successUrl: string;
  returnUrl: string;
};

export type PolarCheckoutResult = {
  url: string;
  amount: number | null;
  currency: string | null;
};

export type BillingRouteDeps = {
  env?: Env;
  origin: () => string;
  authorize: () => Promise<{
    userId: string;
    workspaceId: string;
    email?: string | null;
  } | null>;
  createPolarCheckout: (
    input: PolarCheckoutInput,
    env: Env,
  ) => Promise<PolarCheckoutResult>;
};

/** 303 so a POSTed form lands on a GET of the target. */
function redirectTo(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location } });
}

function pricingWith(error: string): Response {
  return redirectTo(`/pricing?error=${encodeURIComponent(error)}`);
}

async function readPlanKey(request: Request): Promise<string> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body = await request.json().catch(() => null);
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const plan = (body as Record<string, unknown>).plan;
      return typeof plan === "string" ? plan.trim() : "";
    }
    return "";
  }
  const form = await request.formData().catch(() => null);
  return String(form?.get("plan") ?? "").trim();
}

/**
 * POST /api/billing/checkout. Checkout is deliberately disabled unless all
 * required Polar config is present. The workspace/user come from the server
 * session, only configured active plans are accepted, and the returned
 * checkout amount must match the visible plan price before redirecting.
 */
export async function createCheckout(
  request: Request,
  deps: BillingRouteDeps,
): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!checkoutEnabled(env)) return pricingWith("checkout_disabled");

  const user = await deps.authorize();
  if (!user) return redirectTo("/sign-in");

  const planKey = await readPlanKey(request);
  const plan = visiblePlans(env).find((candidate) => candidate.key === planKey);
  if (!plan) return pricingWith("unknown_plan");

  const origin = deps.origin();
  try {
    const checkout = await deps.createPolarCheckout(
      {
        productId: plan.productId,
        externalCustomerId: user.workspaceId,
        customerEmail: user.email ?? null,
        successUrl: `${origin}/pricing?checkout=success&checkout_id={CHECKOUT_ID}`,
        returnUrl: `${origin}/pricing`,
      },
      env,
    );
    if (
      typeof checkout.amount !== "number" ||
      checkout.amount !== plan.amountCents ||
      (checkout.currency !== null &&
        checkout.currency !== undefined &&
        checkout.currency.toUpperCase() !== plan.currency)
    ) {
      console.error("[billing/checkout] price mismatch", {
        plan: plan.key,
        expected: plan.amountCents,
        returned: checkout.amount,
      });
      return pricingWith("price_mismatch");
    }
    if (!/^https?:\/\//i.test(checkout.url)) {
      console.error("[billing/checkout] checkout response missing http(s) url");
      return pricingWith("checkout_failed");
    }
    return redirectTo(checkout.url);
  } catch (error) {
    console.error(
      "[billing/checkout] failed",
      error instanceof Error ? error.name : "unknown",
    );
    return pricingWith("checkout_failed");
  }
}
