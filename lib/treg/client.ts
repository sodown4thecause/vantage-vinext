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
};
export type TregCall = (request: TregRequest) => Promise<{ data: unknown; costUsd: number }>;

const micro = (header: string | null): number | null => {
  const value = Number(header);
  return header?.trim() && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
};

/**
 * The only function that talks to treg. Every call carries a cost cap and its
 * customer, and what it cost is saved under treg's call id.
 */
export function createTregClient(options: {
  token: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  record?: RecordProviderUsage;
}): TregCall {
  const fetcher = options.fetcher ?? fetch;
  return async ({ endpoint, body, maxCostUsd, idempotencyKey, customer, feature, paid, costOf }) => {
    if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0) throw new Error("treg call needs a positive cost cap");
    if (!TAG.test(customer) || !TAG.test(feature)) throw new Error("treg call has an invalid customer or feature tag");
    const response = await fetcher(`${TREG_BASE_URL}/call/${endpoint}${paid ? "" : ":free"}`, {
      method: "POST",
      // Workers refuse redirect: "error". A redirect is not ok, so it fails below and the token goes nowhere else.
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        "X-Treg-Token": options.token,
        "X-Treg-Route-Max-Cost": String(maxCostUsd),
        "X-Treg-Meta": `customer=${customer}, feature=${feature}`,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
    const { ok, status, headers } = response;
    let data: unknown;
    let readable = ok;
    if (ok) {
      try { data = await response.json(); } catch { readable = false; }
    }
    const chargedMicro = micro(headers.get("X-Treg-Cost-Micro"));
    const reported = readable ? costOf?.(data) : undefined;
    const reportedUsd = reported !== undefined && Number.isFinite(reported) && reported >= 0 ? reported : 0;
    const costUsd = Math.max(reportedUsd, (chargedMicro ?? 0) / 1_000_000);
    const id = headers.get("X-Treg-Call-Id")?.trim();
    if (id && (ok || chargedMicro)) {
      await recordProviderUsage({
        id, workspaceId: customer === INTERNAL_CUSTOMER ? null : customer, via: "treg", provider: endpoint.split(".")[0]!,
        feature, costMicro: toMicro(costUsd), chargedMicro,
      }, options.record);
    }
    if (!ok) {
      // Only treg sets X-Treg-Error, so a provider's own error cannot pose as a cap.
      const code = headers.get("X-Treg-Error") === "1" ? headers.get("X-Treg-Error-Code") ?? "" : "";
      if (CUSTOMER_CAPS.has(code)) throw new PaidCallDeniedError("the treg spending cap for this workspace is reached", "treg");
      if (ACCOUNT_PROBLEMS.has(code)) console.error("treg_account_problem", { code });
      // Status only: a provider body can echo credentials or personal data.
      throw new Error(`treg call failed (${status})`);
    }
    if (!readable) throw new Error("treg call returned an unreadable answer");
    return { data, costUsd };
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
  const customer = opts.context?.workspaceId ?? (opts.internal ? INTERNAL_CUSTOMER : undefined);
  if (!customer) throw new Error("treg call needs a customer");
  const send = createTregClient({ token, fetcher: (opts.fetchImpl ?? fetch) as typeof fetch, record: opts.record });
  const gate = opts.gate ?? ungatedPaidCall;
  return gate({
    context: opts.context ?? { sourceKey: "treg" },
    provider: call.provider ?? "treg",
    action: call.action,
    estimateUsd: call.maxUsd,
    signal: opts.signal,
  }, async () => {
    const { data, costUsd } = await send({
      endpoint: call.endpoint, body: call.body, maxCostUsd: call.maxUsd, idempotencyKey: crypto.randomUUID(), paid: true,
      customer, feature: call.action, costOf: call.costOf,
    });
    opts.signal?.throwIfAborted();
    return { value: data, recorded: true, ...(costUsd ? { costUsd } : {}) };
  });
}
