import type { CostContext } from "@/lib/costs/meter";
import type { MeteredKey } from "@/lib/billing/plans";

/**
 * Paid-call gate seam (Slice 10).
 *
 * The real `runPaidCall` runtime (Neon daily budgets, paid-provider opt-in,
 * spend settlement) does NOT port yet — Slice 3/7 owns it. Every meterable
 * adapter accepts an optional `gate` so the real runtime slots in without an
 * adapter API change: the gate receives the estimate before the work runs and
 * the settled `costUsd` after, exactly like the OpenNext `runPaidCall`.
 *
 * Until then the default is `ungatedPaidCall`: a transparent pass-through that
 * performs no budget enforcement. Callers must not treat that as approval to
 * spend — wiring a collector to cron without the real gate is out of bounds.
 */
export type PaidCall = {
  context: CostContext;
  provider: string;
  action: string;
  estimateUsd: number;
  signal?: AbortSignal;
  /** Plan cap consumed before the provider call runs (see lib/billing/paid-call-gate.ts). */
  meter?: { key: MeteredKey; units?: number };
};

export type PaidCallOutcome<T> = {
  value: T;
  costUsd?: number;
  /** True when the client already saved this call to the customer usage ledger. */
  recorded?: boolean;
};

export type PaidCallGate = <T>(
  call: PaidCall,
  work: () => Promise<PaidCallOutcome<T>>,
) => Promise<T>;

/** Thrown by a gate when budget/opt-in policy denies the call. Terminal: never retried by ladders. */
export class PaidCallDeniedError extends Error {
  readonly provider: string;

  constructor(message: string, provider = "unknown") {
    super(message);
    this.name = "PaidCallDeniedError";
    this.provider = provider;
  }
}

export function isPaidCallDenied(error: unknown): boolean {
  return error instanceof PaidCallDeniedError;
}

/** Default gate until Slice 3/7 lands the budgeted runtime. Runs the work, surfaces actual cost. */
export const ungatedPaidCall: PaidCallGate = async (_call, work) =>
  (await work()).value;
