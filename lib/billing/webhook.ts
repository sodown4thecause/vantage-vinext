import {
  recordPaidOrder,
  syncSubscription,
  type BillingStore,
  type PolarOrderLike,
  type PolarSubscriptionLike,
} from "./store";

/** Events this endpoint acts on. Anything else is acknowledged and ignored. */
export const HANDLED_EVENTS = [
  "checkout.updated",
  "order.paid",
  "subscription.created",
  "subscription.updated",
  "subscription.active",
  "subscription.canceled",
  "subscription.revoked",
] as const;
type HandledEvent = (typeof HANDLED_EVENTS)[number];

export type WebhookDeps = {
  store: BillingStore;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  resolveWorkspaceId: (externalId: string) => Promise<string | undefined>;
};

const WEBHOOK_TOLERANCE_SECONDS = 300;

class InvalidPayloadError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isHandled(type: string): type is HandledEvent {
  return (HANDLED_EVENTS as readonly string[]).includes(type);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

function signingKey(secret: string): Uint8Array<ArrayBuffer> | null {
  if (secret.startsWith("whsec_")) {
    return base64ToBytes(secret.slice("whsec_".length));
  }
  return new TextEncoder().encode(secret);
}

export type SignatureCheck =
  | { ok: true }
  | { ok: false; reason: "missing_headers" | "stale_timestamp" | "invalid_signature" };

/**
 * Standard Webhooks verification used by Polar: HMAC-SHA256 over
 * `${webhook-id}.${webhook-timestamp}.${body}`, base64 signatures in
 * `webhook-signature` (`v1,<sig>` tokens), with a bounded replay window.
 */
export async function verifyStandardWebhook(args: {
  id: string;
  timestamp: string;
  signature: string;
  body: string;
  secret: string;
  now?: Date;
}): Promise<SignatureCheck> {
  const { id, timestamp, signature, body, secret } = args;
  if (!id || !timestamp || !signature) {
    return { ok: false, reason: "missing_headers" };
  }
  const parsed = Number(timestamp);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    return { ok: false, reason: "missing_headers" };
  }
  const nowSeconds = Math.floor((args.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - parsed) > WEBHOOK_TOLERANCE_SECONDS) {
    return { ok: false, reason: "stale_timestamp" };
  }

  const keyBytes = signingKey(secret);
  if (!keyBytes) return { ok: false, reason: "invalid_signature" };
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  const expected = bytesToBase64(new Uint8Array(signed));

  for (const token of signature.split(/\s+/)) {
    const [version, candidate] = token.split(",");
    if (version === "v1" && candidate && constantTimeEqual(candidate, expected)) {
      return { ok: true };
    }
  }
  return { ok: false, reason: "invalid_signature" };
}

function toSubscription(data: Record<string, unknown>): PolarSubscriptionLike {
  if (
    typeof data.id !== "string" ||
    typeof data.status !== "string" ||
    typeof data.product_id !== "string" ||
    typeof data.customer_id !== "string"
  ) {
    throw new InvalidPayloadError("invalid subscription payload");
  }
  const customer = isRecord(data.customer) ? data.customer : undefined;
  return {
    id: data.id,
    status: data.status,
    product_id: data.product_id,
    customer_id: data.customer_id,
    cancel_at_period_end: typeof data.cancel_at_period_end === "boolean" ? data.cancel_at_period_end : null,
    current_period_end: typeof data.current_period_end === "string" || data.current_period_end instanceof Date ? data.current_period_end : null,
    ended_at: typeof data.ended_at === "string" || data.ended_at instanceof Date ? data.ended_at : null,
    trial_end: typeof data.trial_end === "string" || data.trial_end instanceof Date ? data.trial_end : null,
    modified_at: typeof data.modified_at === "string" || data.modified_at instanceof Date ? data.modified_at : null,
    created_at: typeof data.created_at === "string" || data.created_at instanceof Date ? data.created_at : null,
    customer: customer
      ? { external_id: typeof customer.external_id === "string" ? customer.external_id : null }
      : null,
  };
}

function toOrder(data: Record<string, unknown>): PolarOrderLike {
  if (typeof data.id !== "string") throw new InvalidPayloadError("invalid order payload");
  const customer = isRecord(data.customer) ? data.customer : undefined;
  return {
    id: data.id,
    status: typeof data.status === "string" ? data.status : null,
    product_id: typeof data.product_id === "string" ? data.product_id : null,
    subscription_id: typeof data.subscription_id === "string" ? data.subscription_id : null,
    customer_id: typeof data.customer_id === "string" ? data.customer_id : null,
    total_amount: typeof data.total_amount === "number" ? data.total_amount : null,
    currency: typeof data.currency === "string" ? data.currency : null,
    customer: customer
      ? { external_id: typeof customer.external_id === "string" ? customer.external_id : null }
      : null,
  };
}

/**
 * POST /api/webhooks/polar. The Standard Webhooks signature is the only
 * authentication (no session). Each webhook-id is processed once; a stale
 * out-of-order subscription update cannot overwrite newer state (store guard).
 */
export async function handlePolarWebhook(
  request: Request,
  deps: WebhookDeps,
): Promise<Response> {
  const env = deps.env ?? process.env;
  const secret = env.POLAR_WEBHOOK_SECRET?.trim();
  if (!secret) {
    console.error("[billing/webhook] POLAR_WEBHOOK_SECRET is not configured");
    return Response.json({ error: "not_configured" }, { status: 503 });
  }

  const body = await request.text();
  const id = request.headers.get("webhook-id") ?? "";
  const timestamp = request.headers.get("webhook-timestamp") ?? "";
  const signature = request.headers.get("webhook-signature") ?? "";
  const verification = await verifyStandardWebhook({
    id,
    timestamp,
    signature,
    body,
    secret,
    now: (deps.now ?? (() => new Date()))(),
  });
  if (!verification.ok) {
    return Response.json({ error: "invalid_signature" }, { status: 403 });
  }

  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return Response.json({ error: "invalid_payload" }, { status: 400 });
  }
  if (!isRecord(event) || typeof event.type !== "string" || !isRecord(event.data)) {
    return Response.json({ error: "invalid_payload" }, { status: 400 });
  }
  if (!isHandled(event.type)) {
    return Response.json({ ok: true, ignored: true }, { status: 202 });
  }

  const type = event.type as HandledEvent;
  const data = event.data;

  // Validate the event-specific payload before claiming the delivery id so a
  // malformed body cannot leave a stuck claim behind.
  let subscription: PolarSubscriptionLike | null = null;
  let order: PolarOrderLike | null = null;
  try {
    if (type.startsWith("subscription.")) subscription = toSubscription(data);
    else if (type === "order.paid") order = toOrder(data);
  } catch (error) {
    if (error instanceof InvalidPayloadError) {
      return Response.json({ error: "invalid_payload" }, { status: 400 });
    }
    throw error;
  }

  const now = (deps.now ?? (() => new Date()))();
  const claim = await deps.store.claimWebhook(id, type, now);
  if (claim === "processed") {
    return Response.json({ ok: true, duplicate: true }, { status: 200 });
  }
  if (claim === "busy") {
    return Response.json({ ok: true, in_progress: true }, { status: 202 });
  }

  try {
    if (subscription) {
      await syncSubscription(deps.store, subscription, env, deps.resolveWorkspaceId);
    } else if (order) {
      await recordPaidOrder(deps.store, order, env, deps.resolveWorkspaceId);
    }
    // checkout.updated changes no entitlement; subscription/order events grant it.
    await deps.store.markWebhookProcessed(id, now);
    return Response.json({ ok: true }, { status: 200 });
  } catch (error) {
    await deps.store.releaseWebhookClaim(id).catch(() => undefined);
    console.error(
      "[billing/webhook] processing failed",
      error instanceof Error ? error.message : "unknown error",
    );
    return Response.json({ error: "processing_failed" }, { status: 500 });
  }
}
