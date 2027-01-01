import { recordProviderUsage, toMicro, type RecordProviderUsage } from "@/lib/billing/provider-usage";
import type { CostContext } from "@/lib/costs/meter";
import type { AdapterEnv } from "@/lib/env";
import { PaidCallDeniedError, ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

export const TREG_BASE_URL = "https://treg.to";
/** The customer tag for work that belongs to us, not to one workspace. */
export const INTERNAL_CUSTOMER = "internal";

/** What treg accepts in a tag. The value comes from our code, never from a model. */
const TAG = /^[\w.:-]{1,128}$/;
const CUSTOMER_CAPS = new Set(["tag_blocked", "tag_spend_cap_reached"]);
/** Problems with our own treg account. Logged by name; the reply holds our balance and is never passed on. */
const ACCOUNT_PROBLEMS = new Set(["insufficient_balance", "platform_daily_cap_reached", "funds_required"]);

export type TregRequest = {
  endpoint: string;
  body: Record<string, unknown>;
  maxCostUsd: number;
  idempotencyKey: string;
  /** The workspace this call is for, or INTERNAL_CUSTOMER. */
  customer: string;
  feature: string;
  /** Free daily route unless true. Callers budget the paid provider before setting it. */
  paid?: boolean;
  /** The provider's own price. treg reports none when it used our key. */
  costOf?: (data: unknown) => number | undefined;
  signal?: AbortSignal;
};
export type TregCall = (request: TregRequest) => Promise<{ data: unknown; costUsd: number; /** False when neither treg nor the provider gave a price. */ priced: boolean }>;

const micro = (header: string | null): number | null => {
  const value = Number(header);
  return header?.trim() && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
};

type TregSend = {
  token: string;
  /** A catalog id, or a provider's own URL. */
  target: string;
  init: { method?: string; headers?: Record<string, string>; body?: BodyInit | null; signal?: AbortSignal | null };
  customer: string;
  feature: string;
  provider: string;
  costOf?: (data: unknown) => number | undefined;
  fetcher: typeof fetch;
  record?: RecordProviderUsage;
};

/**
 * The only function that talks to treg. It names the customer on every call and
 * saves what the call cost under treg's call id.
 */
async function sendToTreg({ token, target, init, customer, feature, provider, costOf, fetcher, record }: TregSend) {
  if (!TAG.test(customer) || !TAG.test(feature)) throw new Error("treg call has an invalid customer or feature tag");
  const response = await fetcher(`${TREG_BASE_URL}/call/${target}`, {
    ...init,
    // Workers refuse redirect: "error". A redirect is not ok, so it fails and the token goes nowhere else.
    redirect: "manual",
    headers: { ...init.headers, "X-Treg-Token": token, "X-Treg-Meta": `customer=${customer}, feature=${feature}` },
  });
  const { ok, status, headers } = response;
  const text = ok ? await response.text() : "";
  let data: unknown;
  let readable = ok;
  if (ok) {
    try { data = JSON.parse(text); } catch { readable = false; }
  }
  const chargedMicro = micro(headers.get("X-Treg-Cost-Micro"));
  const reported = readable ? costOf?.(data) : undefined;
  const reportedUsd = reported !== undefined && Number.isFinite(reported) && reported >= 0 ? reported : 0;
  const costUsd = Math.max(reportedUsd, (chargedMicro ?? 0) / 1_000_000);
  if (ok || chargedMicro) {
    const id = headers.get("X-Treg-Call-Id")?.trim();
    if (id) {
      await recordProviderUsage({
        id, workspaceId: customer === INTERNAL_CUSTOMER ? null : customer, via: "treg", provider, feature,
        costMicro: toMicro(costUsd), chargedMicro,
      }, record);
    } else {
      console.error("provider_usage_not_recorded", { id: null, feature, costMicro: toMicro(costUsd) });
    }
  }
  if (!ok) {
    // Only treg sets X-Treg-Error, so a provider's own error cannot pose as a cap.
    const code = headers.get("X-Treg-Error") === "1" ? headers.get("X-Treg-Error-Code") ?? "" : "";
    if (CUSTOMER_CAPS.has(code)) throw new PaidCallDeniedError("the treg spending cap for this workspace is reached", "treg");
    if (ACCOUNT_PROBLEMS.has(code)) console.error("treg_account_problem", { code });
  }
  const priced = Boolean(chargedMicro) || (reported !== undefined && Number.isFinite(reported) && reported >= 0);
  return { ok, status, text, data, readable, costUsd, priced };
}

/** Calls a treg catalog tool by its id, under a cost cap. */
export function createTregClient(options: {
  token: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  record?: RecordProviderUsage;
}): TregCall {
  const wait = options.timeoutMs;
  const timeoutMs = wait && wait > 0 && wait <= 600_000 ? wait : 30_000;
  return async ({ endpoint, body, maxCostUsd, idempotencyKey, customer, feature, paid, costOf, signal }) => {
    if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0) throw new Error("treg call needs a positive cost cap");
    const { ok, status, readable, data, costUsd, priced } = await sendToTreg({
      token: options.token,
      target: `${endpoint}${paid ? "" : ":free"}`,
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Treg-Route-Max-Cost": String(maxCostUsd),
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]),
      },
      customer, feature, provider: endpoint.split(".")[0]!, costOf, fetcher: options.fetcher ?? fetch, record: options.record,
    });
    // Status only: a provider body can echo credentials or personal data.
    if (!ok) throw new Error(`treg call failed (${status})`);
    if (!readable) throw new Error("treg call returned an unreadable answer");
    return { data, costUsd, priced };
  };
}

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

/** The customer tag for a call, or an error when nobody said who it is for. */
export function tregCustomer(workspaceId: string | undefined, internal = false): string {
  const customer = workspaceId ?? (internal ? INTERNAL_CUSTOMER : undefined);
  if (!customer) throw new Error("treg call needs a customer");
  return customer;
}

/**
 * A fetch for one provider's own API. With treg set up it relays the same
 * request to the same URL on the key saved there; without it, it is plain fetch
 * and the caller sends its own key. `viaTreg` says which, because relayed calls
 * are already in the usage ledger.
 */
export function providerFetch(options: {
  provider: string;
  feature: string;
  workspaceId?: string;
  internal?: boolean;
  costOf: (data: unknown) => number | undefined;
  env?: AdapterEnv;
  fetchImpl?: FetchImpl;
  record?: RecordProviderUsage;
}): { fetch: FetchImpl; viaTreg: boolean } {
  const direct = options.fetchImpl ?? fetch;
  const token = (options.env ?? process.env).TREG_TOKEN?.trim();
  if (!token) return { fetch: direct, viaTreg: false };
  const customer = tregCustomer(options.workspaceId, options.internal);
  return {
    viaTreg: true,
    async fetch(url, init = {}) {
      const headers = Object.fromEntries(new Headers(init.headers));
      // treg adds the provider's key; ours must not travel with the request.
      delete headers.authorization;
      const { status, text } = await sendToTreg({
        token, target: url, init: { method: init.method, headers, body: init.body, signal: init.signal },
        customer, feature: options.feature, provider: options.provider, costOf: options.costOf,
        fetcher: direct as typeof fetch, record: options.record,
      });
      return new Response(text || null, { status, headers: { "content-type": "application/json" } });
    },
  };
}

export type TregOptions = {
  env?: AdapterEnv;
  /** Must name the workspace, unless `internal` is set. */
  context?: CostContext;
  /** Our own shared research, for no single customer. */
  internal?: boolean;
  signal?: AbortSignal;
  gate?: PaidCallGate;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  record?: RecordProviderUsage;
};

export function hasTregToken(env: AdapterEnv = process.env): boolean {
  return Boolean(env.TREG_TOKEN?.trim());
}

/** One paid treg call behind the spend gate. */
export async function tregPaidCall(call: {
  endpoint: string;
  body: Record<string, unknown>;
  action: string;
  maxUsd: number;
  costOf: (data: unknown) => number | undefined;
  /** The budget it counts against. */
  provider?: string;
}, opts: TregOptions = {}): Promise<unknown> {
  opts.signal?.throwIfAborted();
  const token = (opts.env ?? process.env).TREG_TOKEN?.trim();
  if (!token) throw new Error("TREG_TOKEN is not configured");
  const customer = tregCustomer(opts.context?.workspaceId, opts.internal);
  const send = createTregClient({ token, fetcher: (opts.fetchImpl ?? fetch) as typeof fetch, record: opts.record });
  const gate = opts.gate ?? ungatedPaidCall;
  return gate({
    context: opts.context ?? { sourceKey: "treg" },
    provider: call.provider ?? "treg",
    action: call.action,
    estimateUsd: call.maxUsd,
    signal: opts.signal,
  }, async () => {
    const { data, costUsd, priced } = await send({
      endpoint: call.endpoint, body: call.body, maxCostUsd: call.maxUsd, idempotencyKey: crypto.randomUUID(), paid: true,
      customer, feature: call.action, costOf: call.costOf, signal: opts.signal,
    });
    opts.signal?.throwIfAborted();
    return { value: data, recorded: true, ...(priced ? { costUsd } : {}) };
  });
}
