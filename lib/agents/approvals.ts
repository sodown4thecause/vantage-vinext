import type { ApprovalRecord } from "@/lib/agents/types";
import type { ApprovalStore } from "@/lib/agents/store";
import type { CostContext } from "@/lib/costs/meter";
import { PaidCallDeniedError, type PaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

/**
 * Durable approval runtime (Slice 7 prototype of ADR Section 2's gating).
 *
 * Pi Durable has no approvals step, so every metered tool call routes through
 * this gate before its side effect runs:
 *
 * 1. First attempt records a `pending` approval carrying the cost estimate,
 *    then denies — nothing runs, nothing is spent.
 * 2. Liam (or an authorized actor) approves/denies out of band; the console's
 *    ApprovalCard is a view over these records, never the authority.
 * 3. An `approved` record is consumed exactly once, stamped with the tool
 *    call's idempotency key. Spend tools are registered with Pi as
 *    `replay: "unsafe"`, so after a crash Pi will not re-run them; even if our
 *    own code retries with the same operation id, the consumed record
 *    short-circuits instead of double-spending.
 */

export type ApprovalDecision = {
  approved: boolean;
  actor: string;
};

/** Deterministic approval id for a paid call: one logical call = one record. */
export function approvalIdFor(call: PaidCall): string {
  const workspace = call.context.workspaceId ?? "_";
  return [call.provider, call.action, workspace, call.context.sourceKey, call.estimateUsd.toFixed(6)].join(":");
}

export function requestApproval(
  store: ApprovalStore,
  call: PaidCall,
  now = new Date(),
): ApprovalRecord {
  const id = approvalIdFor(call);
  const existing = store.getApproval(id);
  if (existing) return existing;
  const record: ApprovalRecord = {
    id,
    context: call.context,
    provider: call.provider,
    action: call.action,
    estimateUsd: call.estimateUsd,
    status: "pending",
    requestedAt: now.toISOString(),
  };
  store.putApproval(record);
  return record;
}

export function decideApproval(
  store: ApprovalStore,
  id: string,
  decision: ApprovalDecision,
  now = new Date(),
): ApprovalRecord {
  const record = store.getApproval(id);
  if (!record) throw new Error(`Unknown approval: ${id}`);
  if (record.status === "consumed") {
    throw new Error(`Approval ${id} already consumed; a spent approval cannot be re-decided.`);
  }
  const next: ApprovalRecord = {
    ...record,
    status: decision.approved ? "approved" : "denied",
    decidedAt: now.toISOString(),
    actor: decision.actor,
  };
  store.putApproval(next);
  return next;
}

export type DurableApprovalGateOptions = {
  store: ApprovalStore;
  /** Injectable clock (tests). */
  now?: () => Date;
  /**
   * Idempotency key of the surrounding tool operation, when known. Recorded
   * on consumption so an approved spend can be matched to exactly one run.
   */
  operationId?: string;
};

/**
 * A `PaidCallGate` (the Slice 10 seam) backed by durable approval records.
 * Fail-closed by construction: pending or denied means `PaidCallDeniedError`,
 * and the wrapped work function is never invoked.
 */
export function createDurableApprovalGate(options: DurableApprovalGateOptions): PaidCallGate {
  const { store } = options;
  const now = options.now ?? (() => new Date());
  return async (call, work) => {
    const record = requestApproval(store, call, now());
    if (record.status === "denied") {
      throw new PaidCallDeniedError(
        `Paid call denied by ${record.actor ?? "policy"}: ${call.provider}/${call.action}`,
        call.provider,
      );
    }
    if (record.status === "pending") {
      throw new PaidCallDeniedError(
        `Approval pending (${record.id}) for ${call.provider}/${call.action} — estimated $${call.estimateUsd.toFixed(4)}. No spend until approved.`,
        call.provider,
      );
    }
    if (record.status === "consumed") {
      // Same operation retrying after a crash must not spend again. The
      // caller treats this as terminal and resumes from its own checkpoint.
      throw new PaidCallDeniedError(
        `Approval ${record.id} already consumed by operation ${record.idempotencyKey ?? "unknown"}; refusing to re-spend.`,
        call.provider,
      );
    }
    // Approved: consume before running so a concurrent/duplicate call loses.
    store.putApproval({
      ...record,
      status: "consumed",
      idempotencyKey: options.operationId ?? record.id,
    });
    return (await work()).value;
  };
}

/** Sum of estimates for a workspace's approvals, for budget displays. */
export function estimatedSpendByWorkspace(approvals: ApprovalRecord[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const record of approvals) {
    if (record.status !== "consumed") continue;
    const key: CostContext["workspaceId"] = record.context.workspaceId ?? "_";
    totals.set(key, (totals.get(key) ?? 0) + record.estimateUsd);
  }
  return totals;
}
