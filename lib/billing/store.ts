import { planForProduct, type PlanId } from "./plans";
import { neonBillingStore } from "./neon-store";

/**
 * Billing persistence seam for issue #83.
 *
 * The memory implementation is used by unit tests and local preview; Neon
 * (lib/billing/neon-store.ts) is the production implementation once the pinned
 * migration drizzle/pending/0009_billing.sql is approved. Handlers take the
 * store as a dependency so no test needs a database or a live Polar call.
 */

export const PAID_STATUSES = ["active", "trialing", "past_due"] as const;

/** A claim older than this is abandoned (the Worker died mid-run) and can be retaken. */
export const CLAIM_TIMEOUT_MS = 120_000;

export type BillingSubscription = {
  id: string;
  workspaceId: string;
  userId: string;
  polarCustomerId: string;
  productId: string;
  /** Null when the product id is not mapped to a configured plan: records without granting. */
  plan: PlanId | null;
  status: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
  endedAt: Date | null;
  trialEnd?: Date | null;
  polarModifiedAt: Date | null;
};

export type BillingOrder = {
  id: string;
  workspaceId: string;
  userId: string | null;
  polarCustomerId: string | null;
  productId: string | null;
  subscriptionId: string | null;
  status: string;
  totalAmount: number | null;
  currency: string | null;
};

export type WebhookClaimResult = "claimed" | "processed" | "busy";

export interface BillingStore {
  claimWebhook(id: string, type: string, now?: Date): Promise<WebhookClaimResult>;
  markWebhookProcessed(id: string, now?: Date): Promise<void>;
  releaseWebhookClaim(id: string): Promise<void>;
  upsertSubscription(subscription: BillingSubscription): Promise<boolean>;
  getSubscription(id: string): Promise<BillingSubscription | null>;
  listSubscriptions(workspaceId: string): Promise<BillingSubscription[]>;
  recordOrder(order: BillingOrder): Promise<boolean>;
  getOrder(id: string): Promise<BillingOrder | null>;
}

/** Fields read from a Polar subscription (API 2026-10 shape, passed through). */
export type PolarSubscriptionLike = {
  id: string;
  status: string;
  product_id: string;
  customer_id: string;
  cancel_at_period_end?: boolean | null;
  current_period_end?: Date | string | null;
  ended_at?: Date | string | null;
  trial_end?: Date | string | null;
  modified_at?: Date | string | null;
  created_at?: Date | string | null;
  customer?: { external_id?: string | null } | null;
};

/** The fields read from a Polar order. */
export type PolarOrderLike = {
  id: string;
  status?: string | null;
  product_id?: string | null;
  subscription_id?: string | null;
  customer_id?: string | null;
  total_amount?: number | null;
  currency?: string | null;
  customer?: { external_id?: string | null } | null;
};

type Env = Record<string, string | undefined>;

function toDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function isLiveSubscription(
  subscription: BillingSubscription,
  now: Date = new Date(),
): boolean {
  if (subscription.plan !== "pro") return false;
  if (!(PAID_STATUSES as readonly string[]).includes(subscription.status)) return false;
  if (subscription.endedAt !== null && subscription.endedAt <= now) return false;
  return true;
}

/**
 * Effective plan decided server-side: an operator grant (`workspaces.plan`) or
 * any live Pro subscription for the workspace. Never trusts client state.
 */
export function effectivePlan(
  manualPlan: string | null | undefined,
  subscriptions: readonly BillingSubscription[],
  now: Date = new Date(),
): PlanId {
  if (manualPlan === "pro") return "pro";
  return subscriptions.some((subscription) => isLiveSubscription(subscription, now))
    ? "pro"
    : "free";
}

function cloneSubscription(subscription: BillingSubscription): BillingSubscription {
  return {
    ...subscription,
    currentPeriodEnd: subscription.currentPeriodEnd
      ? new Date(subscription.currentPeriodEnd)
      : null,
    endedAt: subscription.endedAt ? new Date(subscription.endedAt) : null,
    trialEnd: subscription.trialEnd ? new Date(subscription.trialEnd) : null,
    polarModifiedAt: subscription.polarModifiedAt
      ? new Date(subscription.polarModifiedAt)
      : null,
  };
}

type WebhookEvent = { type: string; receivedAt: Date; processedAt: Date | null };

const subscriptions = new Map<string, BillingSubscription>();
const orders = new Map<string, BillingOrder>();
const webhookEvents = new Map<string, WebhookEvent>();

export function resetMemoryBillingStore(): void {
  subscriptions.clear();
  orders.clear();
  webhookEvents.clear();
}

export const memoryBillingStore: BillingStore = {
  async claimWebhook(id, type, now = new Date()) {
    const existing = webhookEvents.get(id);
    if (!existing) {
      webhookEvents.set(id, { type, receivedAt: now, processedAt: null });
      return "claimed";
    }
    if (existing.processedAt) return "processed";
    if (now.getTime() - existing.receivedAt.getTime() >= CLAIM_TIMEOUT_MS) {
      existing.receivedAt = now;
      existing.type = type;
      return "claimed";
    }
    return "busy";
  },

  async markWebhookProcessed(id, now = new Date()) {
    const existing = webhookEvents.get(id);
    if (existing) existing.processedAt = now;
  },

  async releaseWebhookClaim(id) {
    webhookEvents.delete(id);
  },

  async upsertSubscription(subscription) {
    const existing = subscriptions.get(subscription.id);
    if (
      existing?.polarModifiedAt &&
      subscription.polarModifiedAt &&
      subscription.polarModifiedAt < existing.polarModifiedAt
    ) {
      return false;
    }
    subscriptions.set(subscription.id, cloneSubscription(subscription));
    return true;
  },

  async getSubscription(id) {
    const existing = subscriptions.get(id);
    return existing ? cloneSubscription(existing) : null;
  },

  async listSubscriptions(workspaceId) {
    return [...subscriptions.values()]
      .filter((subscription) => subscription.workspaceId === workspaceId)
      .map(cloneSubscription);
  },

  async recordOrder(order) {
    if (orders.has(order.id)) return false;
    orders.set(order.id, { ...order });
    return true;
  },

  async getOrder(id) {
    const existing = orders.get(id);
    return existing ? { ...existing } : null;
  },
};

/**
 * Upserts our copy of a canonical Polar subscription. Returns false without
 * writing when the purchase has no resolvable workspace. The store refuses to
 * move a row backwards on an older `modified_at`.
 */
export async function syncSubscription(
  store: BillingStore,
  subscription: PolarSubscriptionLike,
  env: Env,
  resolveWorkspaceId: (externalId: string) => Promise<string | undefined>,
): Promise<boolean> {
  const externalId = subscription.customer?.external_id?.trim();
  if (!externalId) return false;
  const workspaceId = await resolveWorkspaceId(externalId);
  if (!workspaceId) return false;

  const plan = planForProduct(subscription.product_id, env);
  const record: BillingSubscription = {
    id: subscription.id,
    workspaceId,
    userId: externalId,
    polarCustomerId: subscription.customer_id,
    productId: subscription.product_id,
    plan: plan?.grants ?? null,
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancel_at_period_end === true,
    currentPeriodEnd: toDate(subscription.current_period_end),
    endedAt: toDate(subscription.ended_at),
    trialEnd: toDate(subscription.trial_end),
    polarModifiedAt:
      toDate(subscription.modified_at) ?? toDate(subscription.created_at),
  };
  return store.upsertSubscription(record);
}

/** Records a paid order once; orders are immutable once paid. */
export async function recordPaidOrder(
  store: BillingStore,
  order: PolarOrderLike,
  env: Env,
  resolveWorkspaceId: (externalId: string) => Promise<string | undefined>,
): Promise<boolean> {
  const externalId = order.customer?.external_id?.trim() ?? "";
  const workspaceId = externalId ? await resolveWorkspaceId(externalId) : undefined;
  if (!workspaceId) return false;
  return store.recordOrder({
    id: order.id,
    workspaceId,
    userId: externalId || null,
    polarCustomerId: order.customer_id ?? null,
    productId: order.product_id ?? null,
    subscriptionId: order.subscription_id ?? null,
    status: order.status ?? "paid",
    totalAmount: typeof order.total_amount === "number" ? order.total_amount : null,
    currency: order.currency ?? null,
  });
}

export function getBillingStore(): BillingStore {
  return process.env.VANTAGE_BACKEND === "memory"
    ? memoryBillingStore
    : neonBillingStore;
}
