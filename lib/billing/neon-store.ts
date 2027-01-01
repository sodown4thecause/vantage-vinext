import { and, eq, isNull, lt, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import {
  billingOrders,
  billingSubscriptions,
  billingWebhookEvents,
} from "@/lib/db/schema";
import {
  CLAIM_TIMEOUT_MS,
  type BillingOrder,
  type BillingStore,
  type BillingSubscription,
} from "./store";
import type { PlanId } from "./plans";

type SubscriptionRow = typeof billingSubscriptions.$inferSelect;
type OrderRow = typeof billingOrders.$inferSelect;

function toSubscription(row: SubscriptionRow): BillingSubscription {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    polarCustomerId: row.polarCustomerId,
    productId: row.productId,
    plan: (row.plan as PlanId | null) ?? null,
    status: row.status,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    currentPeriodEnd: row.currentPeriodEnd,
    endedAt: row.endedAt,
    trialEnd: row.trialEnd,
    polarModifiedAt: row.polarModifiedAt,
  };
}

function toOrder(row: OrderRow): BillingOrder {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    polarCustomerId: row.polarCustomerId,
    productId: row.productId,
    subscriptionId: row.subscriptionId,
    status: row.status,
    totalAmount: row.totalAmount,
    currency: row.currency,
  };
}

/** Neon-backed billing store; requires drizzle/pending/0009_billing.sql to be applied. */
export const neonBillingStore: BillingStore = {
  async claimWebhook(id, type, now = new Date()) {
    const db = getDb();
    const taken = await db
      .insert(billingWebhookEvents)
      .values({ id, type, receivedAt: now })
      .onConflictDoUpdate({
        target: billingWebhookEvents.id,
        set: { receivedAt: now, type },
        setWhere: and(
          isNull(billingWebhookEvents.processedAt),
          lt(
            billingWebhookEvents.receivedAt,
            sql`${now}::timestamptz - make_interval(secs => ${CLAIM_TIMEOUT_MS / 1000})`,
          ),
        ),
      })
      .returning({ id: billingWebhookEvents.id });
    if (taken.length > 0) return "claimed";
    const [row] = await db
      .select({ processedAt: billingWebhookEvents.processedAt })
      .from(billingWebhookEvents)
      .where(eq(billingWebhookEvents.id, id))
      .limit(1);
    return row?.processedAt ? "processed" : "busy";
  },

  async markWebhookProcessed(id, now = new Date()) {
    await getDb()
      .update(billingWebhookEvents)
      .set({ processedAt: now })
      .where(eq(billingWebhookEvents.id, id));
  },

  async releaseWebhookClaim(id) {
    await getDb()
      .delete(billingWebhookEvents)
      .where(eq(billingWebhookEvents.id, id));
  },

  async upsertSubscription(subscription) {
    const db = getDb();
    const now = new Date();
    const values = {
      id: subscription.id,
      workspaceId: subscription.workspaceId,
      userId: subscription.userId,
      polarCustomerId: subscription.polarCustomerId,
      productId: subscription.productId,
      plan: subscription.plan,
      status: subscription.status,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      currentPeriodEnd: subscription.currentPeriodEnd,
      endedAt: subscription.endedAt,
      trialEnd: subscription.trialEnd ?? null,
      polarModifiedAt: subscription.polarModifiedAt,
      updatedAt: now,
    };
    const rows = await db
      .insert(billingSubscriptions)
      .values(values)
      .onConflictDoUpdate({
        target: billingSubscriptions.id,
        set: {
          workspaceId: values.workspaceId,
          userId: values.userId,
          polarCustomerId: values.polarCustomerId,
          productId: values.productId,
          plan: values.plan,
          status: values.status,
          cancelAtPeriodEnd: values.cancelAtPeriodEnd,
          currentPeriodEnd: values.currentPeriodEnd,
          endedAt: values.endedAt,
          trialEnd: values.trialEnd,
          polarModifiedAt: values.polarModifiedAt,
          updatedAt: values.updatedAt,
        },
        setWhere: sql`${billingSubscriptions.polarModifiedAt} is null
          or excluded."polar_modified_at" is null
          or excluded."polar_modified_at" >= ${billingSubscriptions.polarModifiedAt}`,
      })
      .returning({ id: billingSubscriptions.id });
    return rows.length > 0;
  },

  async getSubscription(id) {
    const [row] = await getDb()
      .select()
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.id, id))
      .limit(1);
    return row ? toSubscription(row) : null;
  },

  async listSubscriptions(workspaceId) {
    const rows = await getDb()
      .select()
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.workspaceId, workspaceId));
    return rows.map(toSubscription);
  },

  async recordOrder(order) {
    const rows = await getDb()
      .insert(billingOrders)
      .values({
        id: order.id,
        workspaceId: order.workspaceId,
        userId: order.userId,
        polarCustomerId: order.polarCustomerId,
        productId: order.productId,
        subscriptionId: order.subscriptionId,
        status: order.status,
        totalAmount: order.totalAmount,
        currency: order.currency,
      })
      .onConflictDoNothing({ target: billingOrders.id })
      .returning({ id: billingOrders.id });
    return rows.length > 0;
  },

  async getOrder(id) {
    const [row] = await getDb()
      .select()
      .from(billingOrders)
      .where(eq(billingOrders.id, id))
      .limit(1);
    return row ? toOrder(row) : null;
  },
};
