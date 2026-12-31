import type { CostContext } from "@/lib/costs/meter";
import type { AdapterEnv } from "@/lib/env";
import { createTregClient } from "@/lib/experiments/treg";
import { ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

export type TregOptions = {
  env?: AdapterEnv;
  context?: CostContext;
  signal?: AbortSignal;
  gate?: PaidCallGate;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
};

export function hasTregToken(env: AdapterEnv = process.env): boolean {
  return Boolean(env.TREG_TOKEN?.trim());
}

/**
 * One paid treg call behind the spend gate. treg uses the team's own provider
 * key when it holds one and reports no charge for it, so `costOf` reads what
 * the provider itself says the call cost.
 */
export async function tregPaidCall(call: {
  endpoint: string;
  body: Record<string, unknown>;
  action: string;
  maxUsd: number;
  costOf: (data: unknown) => number | undefined;
}, opts: TregOptions = {}): Promise<unknown> {
  opts.signal?.throwIfAborted();
  const token = (opts.env ?? process.env).TREG_TOKEN?.trim();
  if (!token) throw new Error("TREG_TOKEN is not configured");
  const send = createTregClient({ token, fetcher: (opts.fetchImpl ?? fetch) as typeof fetch });
  const gate = opts.gate ?? ungatedPaidCall;
  return gate({
    context: opts.context ?? { sourceKey: "treg" },
    provider: "treg",
    action: call.action,
    estimateUsd: call.maxUsd,
    signal: opts.signal,
  }, async () => {
    const { data, costUsd } = await send({
      endpoint: call.endpoint, body: call.body, maxCostUsd: call.maxUsd, idempotencyKey: crypto.randomUUID(), paid: true,
    });
    opts.signal?.throwIfAborted();
    const reported = call.costOf(data);
    const cost = reported !== undefined && Number.isFinite(reported) && reported >= 0 ? Math.max(reported, costUsd) : costUsd || undefined;
    return { value: data, ...(cost === undefined ? {} : { costUsd: cost }) };
  });
}
