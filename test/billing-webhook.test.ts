import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { handlePolarWebhook } from "@/lib/billing/webhook";
import {
  memoryBillingStore,
  resetMemoryBillingStore,
  type BillingStore,
} from "@/lib/billing/store";
import { effectivePlan } from "@/lib/billing/store";

const MONTHLY_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "00000000-0000-4000-8000-000000000083";
const SECRET = "whsec_" + Buffer.from("test-secret").toString("base64");
const NOW = new Date("2026-12-17T12:00:00Z");

const env = {
  POLAR_CHECKOUT_ENABLED: "true",
  POLAR_ACCESS_TOKEN: "polar_oat_test",
  POLAR_WEBHOOK_SECRET: SECRET,
  POLAR_PRODUCT_PRO_MONTHLY: MONTHLY_ID,
  POLAR_PRODUCT_PRO_YEARLY: "22222222-2222-4222-8222-222222222222",
};

const resolve = async (externalId: string) =>
  externalId === "external_1" ? WORKSPACE_ID : undefined;

function sign(body: string, id: string, timestamp: string, secret = SECRET): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return `v1,${signature}`;
}

function webhookRequest(
  event: unknown,
  options: {
    id?: string;
    timestamp?: number;
    signature?: string;
    rawBody?: string;
  } = {},
): Request {
  const body = options.rawBody ?? JSON.stringify(event);
  const id = options.id ?? "wh_1";
  const timestamp = String(options.timestamp ?? Math.floor(NOW.getTime() / 1000));
  return new Request("http://localhost/api/webhooks/polar", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": options.signature ?? sign(body, id, timestamp),
    },
    body,
  });
}

function subscriptionEvent(
  type: string,
  data: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type,
    data: {
      id: "sub_1",
      status: "active",
      product_id: MONTHLY_ID,
      customer_id: "cus_1",
      customer: { external_id: "external_1" },
      modified_at: "2026-12-17T10:00:00.000Z",
      created_at: "2026-12-16T00:00:00.000Z",
      ...data,
    },
  };
}

function deps(overrides: Partial<Parameters<typeof handlePolarWebhook>[1]> = {}) {
  return {
    store: memoryBillingStore,
    env,
    now: () => NOW,
    resolveWorkspaceId: resolve,
    ...overrides,
  };
}

beforeEach(() => {
  resetMemoryBillingStore();
});

describe("POST /api/webhooks/polar", () => {
  it("fails closed with 503 when the webhook secret is not configured", async () => {
    const res = await handlePolarWebhook(webhookRequest(subscriptionEvent("subscription.active")), deps({ env: {} }));
    expect(res.status).toBe(503);
  });

  it("rejects missing, forged, or stale signatures with 403", async () => {
    const event = subscriptionEvent("subscription.active");
    const forged = await handlePolarWebhook(
      webhookRequest(event, { signature: "v1,AAAA" }),
      deps(),
    );
    expect(forged.status).toBe(403);

    const stale = await handlePolarWebhook(
      webhookRequest(event, { timestamp: Math.floor(NOW.getTime() / 1000) - 3600 }),
      deps(),
    );
    expect(stale.status).toBe(403);

    const missing = await handlePolarWebhook(
      new Request("http://localhost/api/webhooks/polar", {
        method: "POST",
        body: JSON.stringify(event),
      }),
      deps(),
    );
    expect(missing.status).toBe(403);
  });

  it("returns 400 for malformed JSON and 202 for unknown event types", async () => {
    const bad = await handlePolarWebhook(
      webhookRequest(null, { rawBody: "{not-json" }),
      deps(),
    );
    expect(bad.status).toBe(400);

    const unknown = await handlePolarWebhook(
      webhookRequest({ type: "product.created", data: { id: "prod_1" } }),
      deps(),
    );
    expect(unknown.status).toBe(202);
    expect(await unknown.json()).toMatchObject({ ok: true, ignored: true });
  });

  it("verifies, claims once, and syncs an active subscription", async () => {
    const event = subscriptionEvent("subscription.active", { trial_end: "2026-12-30T00:00:00.000Z" });
    const res = await handlePolarWebhook(webhookRequest(event), deps());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const stored = await memoryBillingStore.getSubscription("sub_1");
    expect(stored?.status).toBe("active");
    expect(stored?.workspaceId).toBe(WORKSPACE_ID);
    expect(stored?.trialEnd).toEqual(new Date("2026-12-30T00:00:00.000Z"));
    expect(stored?.trialEnd).not.toBe((await memoryBillingStore.getSubscription("sub_1"))?.trialEnd);
    expect(effectivePlan("free", stored ? [stored] : [], NOW)).toBe("pro");
  });

  it("processes a duplicate webhook id once", async () => {
    const event = subscriptionEvent("subscription.active");
    const first = await handlePolarWebhook(webhookRequest(event, { id: "wh_dup" }), deps());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });

    const second = await handlePolarWebhook(webhookRequest(event, { id: "wh_dup" }), deps());
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ ok: true, duplicate: true });
  });

  it("ignores an older out-of-order subscription update", async () => {
    await handlePolarWebhook(
      webhookRequest(
        subscriptionEvent("subscription.active", {
          modified_at: "2026-12-17T11:00:00.000Z",
        }),
        { id: "wh_newer" },
      ),
      deps(),
    );
    const older = await handlePolarWebhook(
      webhookRequest(
        subscriptionEvent("subscription.canceled", {
          status: "canceled",
          ended_at: "2026-12-01T00:00:00.000Z",
          modified_at: "2026-12-17T09:00:00.000Z",
        }),
        { id: "wh_older" },
      ),
      deps(),
    );
    expect(older.status).toBe(200);
    const stored = await memoryBillingStore.getSubscription("sub_1");
    expect(stored?.status).toBe("active");
    expect(stored?.endedAt).toBeNull();
    expect(effectivePlan("free", stored ? [stored] : [], NOW)).toBe("pro");
  });

  it("records a paid order once across distinct deliveries", async () => {
    const event = {
      type: "order.paid",
      data: {
        id: "ord_1",
        status: "paid",
        product_id: MONTHLY_ID,
        subscription_id: "sub_1",
        customer_id: "cus_1",
        total_amount: 1900,
        currency: "usd",
        customer: { external_id: "external_1" },
      },
    };
    const first = await handlePolarWebhook(webhookRequest(event, { id: "wh_order_1" }), deps());
    expect(first.status).toBe(200);
    const second = await handlePolarWebhook(
      webhookRequest({ ...event, data: { ...event.data, total_amount: 4800 } }, { id: "wh_order_2" }),
      deps(),
    );
    expect(second.status).toBe(200);
    const order = await memoryBillingStore.getOrder("ord_1");
    expect(order?.totalAmount).toBe(1900);
  });

  it("acknowledges checkout.updated without changing entitlement", async () => {
    const res = await handlePolarWebhook(
      webhookRequest({ type: "checkout.updated", data: { id: "chk_1", status: "open" } }),
      deps(),
    );
    expect(res.status).toBe(200);
    expect(await memoryBillingStore.listSubscriptions(WORKSPACE_ID)).toEqual([]);
  });

  it("releases the claim when processing fails so Polar can retry", async () => {
    let shouldFail = true;
    const failingStore: BillingStore = {
      ...memoryBillingStore,
      async upsertSubscription(subscription) {
        if (shouldFail) throw new Error("database unavailable");
        return memoryBillingStore.upsertSubscription(subscription);
      },
    };
    const event = subscriptionEvent("subscription.active");
    const failed = await handlePolarWebhook(webhookRequest(event, { id: "wh_retry" }), deps({ store: failingStore }));
    expect(failed.status).toBe(500);

    shouldFail = false;
    const retried = await handlePolarWebhook(webhookRequest(event, { id: "wh_retry" }), deps({ store: failingStore }));
    expect(retried.status).toBe(200);
    expect((await memoryBillingStore.getSubscription("sub_1"))?.status).toBe("active");
  });
});
