import { beforeEach, describe, expect, it } from "vitest";

import { effectivePlan, isLiveSubscription, syncSubscription, type BillingSubscription, type PolarSubscriptionLike } from "@/lib/billing/store";
import { memoryBillingStore, resetMemoryBillingStore } from "@/lib/billing/store";

const MONTHLY_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "00000000-0000-4000-8000-000000000083";

const env = {
  POLAR_CHECKOUT_ENABLED: "true",
  POLAR_ACCESS_TOKEN: "polar_oat_test",
  POLAR_WEBHOOK_SECRET: "whsec_dGVzdC1zZWNyZXQ=",
  POLAR_PRODUCT_PRO_MONTHLY: MONTHLY_ID,
  POLAR_PRODUCT_PRO_YEARLY: "22222222-2222-4222-8222-222222222222",
};

function sub(overrides: Partial<BillingSubscription> = {}): BillingSubscription {
  return {
    id: "sub_1",
    workspaceId: WORKSPACE_ID,
    userId: "user_1",
    polarCustomerId: "cus_1",
    productId: MONTHLY_ID,
    plan: "pro",
    status: "active",
    cancelAtPeriodEnd: false,
    currentPeriodEnd: new Date("2027-01-01T00:00:00Z"),
    endedAt: null,
    polarModifiedAt: new Date("2026-12-17T00:00:00Z"),
    ...overrides,
  };
}

function polarSub(overrides: Partial<PolarSubscriptionLike> = {}): PolarSubscriptionLike {
  return {
    id: "sub_1",
    status: "active",
    product_id: MONTHLY_ID,
    customer_id: "cus_1",
    customer: { external_id: "external_1" },
    modified_at: "2026-12-17T00:00:00.000Z",
    created_at: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

const resolve = async (externalId: string) => (externalId === "external_1" ? WORKSPACE_ID : undefined);

beforeEach(() => {
  resetMemoryBillingStore();
});

describe("workspace entitlement", () => {
  it("keeps an operator Pro grant even with no subscription", () => {
    expect(effectivePlan("pro", [])).toBe("pro");
    expect(effectivePlan("free", [])).toBe("free");
    expect(effectivePlan(undefined, [])).toBe("free");
  });

  it("grants Pro only for a live paid subscription status", () => {
    for (const status of ["active", "trialing", "past_due"]) {
      expect(isLiveSubscription(sub({ status }))).toBe(true);
      expect(effectivePlan("free", [sub({ status })])).toBe("pro");
    }
    for (const status of ["canceled", "revoked", "incomplete", "unpaid"]) {
      expect(isLiveSubscription(sub({ status }))).toBe(false);
      expect(effectivePlan("free", [sub({ status })])).toBe("free");
    }
  });

  it("keeps access until the period ends for a cancel-at-period-end subscription", () => {
    const now = new Date("2026-12-17T00:00:00Z");
    const pendingCancel = sub({ cancelAtPeriodEnd: true, endedAt: null });
    expect(isLiveSubscription(pendingCancel, now)).toBe(true);
    expect(isLiveSubscription(sub({ cancelAtPeriodEnd: true, endedAt: new Date("2026-12-20T00:00:00Z") }), now)).toBe(true);
    expect(isLiveSubscription(sub({ cancelAtPeriodEnd: true, endedAt: new Date("2026-12-01T00:00:00Z") }), now)).toBe(false);
  });

  it("does not grant Pro for a subscription mapped to an unknown product", () => {
    expect(isLiveSubscription(sub({ plan: null }))).toBe(false);
    expect(effectivePlan("free", [sub({ plan: null })])).toBe("free");
  });
});

describe("subscription sync", () => {
  it("stores a configured subscription against the resolved workspace", async () => {
    const wrote = await syncSubscription(memoryBillingStore, polarSub(), env, resolve);
    expect(wrote).toBe(true);
    const stored = await memoryBillingStore.getSubscription("sub_1");
    expect(stored).toMatchObject({
      id: "sub_1",
      workspaceId: WORKSPACE_ID,
      userId: "external_1",
      productId: MONTHLY_ID,
      plan: "pro",
      status: "active",
    });
  });

  it("ignores purchases with no external customer id or unknown workspace", async () => {
    expect(await syncSubscription(memoryBillingStore, polarSub({ customer: { external_id: null } }), env, resolve)).toBe(false);
    expect(await syncSubscription(memoryBillingStore, polarSub({ customer: { external_id: "other" } }), env, resolve)).toBe(false);
    expect(await memoryBillingStore.getSubscription("sub_1")).toBeNull();
  });

  it("stores an unknown product without granting Pro", async () => {
    await syncSubscription(memoryBillingStore, polarSub({ product_id: "33333333-3333-4333-8333-333333333333" }), env, resolve);
    const stored = await memoryBillingStore.getSubscription("sub_1");
    expect(stored).toMatchObject({ productId: "33333333-3333-4333-8333-333333333333", plan: null });
    expect(effectivePlan("free", stored ? [stored] : [])).toBe("free");
  });

  it("never moves a subscription backwards on stale out-of-order deliveries", async () => {
    await syncSubscription(memoryBillingStore, polarSub({ status: "active", modified_at: "2026-12-17T10:00:00.000Z" }), env, resolve);
    await syncSubscription(memoryBillingStore, polarSub({ status: "canceled", ended_at: "2026-12-17T09:00:00.000Z", modified_at: "2026-12-17T09:00:00.000Z" }), env, resolve);
    const stored = await memoryBillingStore.getSubscription("sub_1");
    expect(stored?.status).toBe("active");
    expect(stored?.endedAt).toBeNull();

    await syncSubscription(memoryBillingStore, polarSub({ status: "canceled", ended_at: "2026-12-18T00:00:00.000Z", modified_at: "2026-12-18T00:00:00.000Z" }), env, resolve);
    const updated = await memoryBillingStore.getSubscription("sub_1");
    expect(updated?.status).toBe("canceled");
    expect(updated?.endedAt?.toISOString()).toBe("2026-12-18T00:00:00.000Z");
  });
});

describe("webhook claims and orders", () => {
  it("claims a webhook id once, reports busy while held, and processed after completion", async () => {
    const t0 = new Date("2026-12-17T00:00:00Z");
    expect(await memoryBillingStore.claimWebhook("wh_1", "subscription.active", t0)).toBe("claimed");
    expect(await memoryBillingStore.claimWebhook("wh_1", "subscription.active", new Date(t0.getTime() + 1000))).toBe("busy");
    await memoryBillingStore.markWebhookProcessed("wh_1", new Date(t0.getTime() + 2000));
    expect(await memoryBillingStore.claimWebhook("wh_1", "subscription.active", new Date(t0.getTime() + 3000))).toBe("processed");
  });

  it("can reclaim an abandoned webhook claim and release a failed one", async () => {
    const t0 = new Date("2026-12-17T00:00:00Z");
    expect(await memoryBillingStore.claimWebhook("wh_stale", "subscription.active", t0)).toBe("claimed");
    expect(await memoryBillingStore.claimWebhook("wh_stale", "subscription.active", new Date(t0.getTime() + 600_000))).toBe("claimed");

    expect(await memoryBillingStore.claimWebhook("wh_fail", "subscription.active", t0)).toBe("claimed");
    await memoryBillingStore.releaseWebhookClaim("wh_fail");
    expect(await memoryBillingStore.claimWebhook("wh_fail", "subscription.active", t0)).toBe("claimed");
  });

  it("records each paid order once", async () => {
    const order = {
      id: "ord_1",
      workspaceId: WORKSPACE_ID,
      userId: "external_1",
      polarCustomerId: "cus_1",
      productId: MONTHLY_ID,
      subscriptionId: "sub_1",
      status: "paid",
      totalAmount: 1900,
      currency: "usd",
    };
    expect(await memoryBillingStore.recordOrder(order)).toBe(true);
    expect(await memoryBillingStore.recordOrder({ ...order, totalAmount: 4800 })).toBe(false);
    expect((await memoryBillingStore.getOrder("ord_1"))?.totalAmount).toBe(1900);
  });
});
