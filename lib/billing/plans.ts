/**
 * Single server-side plan definition for cutover safety (issue #83).
 *
 * Prices, product mappings and limits live here; the pricing page, checkout
 * handler, webhook sync and metered caps all read this one module so visible
 * prices cannot drift from checkout or limits. Checkout stays deliberately
 * disabled unless every required Polar value is present.
 */

export const PLAN_IDS = ["free", "pro"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const LIMIT_KEYS = [
  "projects",
  "keywords",
  "sources",
  "scored_leads_per_day",
  "deep_searches_per_month",
  "discovery_reports",
  "reply_briefs",
  "alerts_3h",
  "scan_interval_hours",
  "seo_credits_per_month",
  "seo_questions_per_month",
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

export type Limits = Record<LimitKey, number>;

/** Limit keys tracked in workspace_usage and consumed atomically. */
export const METERED_KEYS = [
  "scored_leads_per_day",
  "deep_searches_per_month",
  "seo_credits_per_month",
  "seo_questions_per_month",
] as const;
export type MeteredKey = (typeof METERED_KEYS)[number];

/** Existing subscriber promises from the OpenNext plan table; do not silently lower them. */
export const DEFAULT_LIMITS: Record<PlanId, Limits> = {
  free: {
    projects: 1,
    keywords: 5,
    sources: 8,
    scored_leads_per_day: 20,
    deep_searches_per_month: 0,
    discovery_reports: 1,
    reply_briefs: 0,
    alerts_3h: 0,
    scan_interval_hours: 24,
    seo_credits_per_month: 6,
    seo_questions_per_month: 10,
  },
  pro: {
    projects: 3,
    keywords: 25,
    sources: 25,
    scored_leads_per_day: 100,
    deep_searches_per_month: 5,
    discovery_reports: 1,
    reply_briefs: 1,
    alerts_3h: 1,
    scan_interval_hours: 3,
    seo_credits_per_month: 60,
    seo_questions_per_month: 150,
  },
};

export type BillingServer = "sandbox" | "production";

export type BillingPlan = {
  key: "pro_monthly" | "pro_yearly";
  name: string;
  priceLabel: string;
  /** Must equal the amount Polar charges for the configured product. */
  amountCents: number;
  currency: "USD";
  interval: "month" | "year";
  grants: Exclude<PlanId, "free">;
  productIdEnv: "POLAR_PRODUCT_PRO_MONTHLY" | "POLAR_PRODUCT_PRO_YEARLY";
};

/**
 * Prices are the published labels audited on 8 Dec 2026 ($19/month, $48/year).
 * They are not a licence to provision SKUs: Polar remains the charging source,
 * and checkout refuses a checkout session whose returned amount differs.
 */
export const BILLING_PLANS: readonly BillingPlan[] = [
  {
    key: "pro_monthly",
    name: "Pro monthly",
    priceLabel: "$19",
    amountCents: 1900,
    currency: "USD",
    interval: "month",
    grants: "pro",
    productIdEnv: "POLAR_PRODUCT_PRO_MONTHLY",
  },
  {
    key: "pro_yearly",
    name: "Pro yearly",
    priceLabel: "$48",
    amountCents: 4800,
    currency: "USD",
    interval: "year",
    grants: "pro",
    productIdEnv: "POLAR_PRODUCT_PRO_YEARLY",
  },
];

export type ConfiguredBillingPlan = BillingPlan & { productId: string };

export type BillingConfig = {
  server: BillingServer;
  checkoutEnabled: boolean;
  plans: ConfiguredBillingPlan[];
};

type Env = Record<string, string | undefined>;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Polar product ids are UUIDs; anything else is an unfilled placeholder. */
export function isConfiguredProductId(productId: string | undefined): productId is string {
  return typeof productId === "string" && UUID_RE.test(productId);
}

/** Anything other than exactly "production" is the sandbox, so a typo can never charge cards. */
export function billingServer(env: Env = process.env): BillingServer {
  return env.POLAR_SERVER?.trim() === "production" ? "production" : "sandbox";
}

function configuredPlans(env: Env): ConfiguredBillingPlan[] {
  const plans: ConfiguredBillingPlan[] = [];
  for (const plan of BILLING_PLANS) {
    const productId = env[plan.productIdEnv]?.trim();
    if (isConfiguredProductId(productId)) {
      plans.push({ ...plan, productId });
    }
  }
  return plans;
}

function hasRequiredSecrets(env: Env): boolean {
  return Boolean(env.POLAR_ACCESS_TOKEN?.trim() && env.POLAR_WEBHOOK_SECRET?.trim());
}

/**
 * Checkout is enabled only by an exact opt-in plus valid credentials and both
 * product ids. With webhook secret or either product missing, purchases could
 * take money without granting or identifying the plan, so all stay off.
 */
export function checkoutEnabled(env: Env = process.env): boolean {
  return (
    env.POLAR_CHECKOUT_ENABLED === "true" &&
    hasRequiredSecrets(env) &&
    configuredPlans(env).length === BILLING_PLANS.length
  );
}

/** Plans the pricing page may display and offer; empty while checkout is off. */
export function visiblePlans(env: Env = process.env): ConfiguredBillingPlan[] {
  return checkoutEnabled(env) ? configuredPlans(env) : [];
}

/** Map a Polar product id to its plan for webhook sync, even while checkout is off. */
export function planForProduct(
  productId: string,
  env: Env = process.env,
): ConfiguredBillingPlan | undefined {
  return configuredPlans(env).find((plan) => plan.productId.toLowerCase() === productId.toLowerCase());
}

export function billingConfig(env: Env = process.env): BillingConfig {
  return {
    server: billingServer(env),
    checkoutEnabled: checkoutEnabled(env),
    plans: visiblePlans(env),
  };
}
