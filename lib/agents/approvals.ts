import type { ApprovalRecord } from "@/lib/agents/types";
import type { ApprovalStore } from "@/lib/agents/store";
import type { CostContext } from "@/lib/costs/meter";
import { PaidCallDeniedError, type PaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

/**
 * Durable, operation-scoped approval attempts. A grant is consumed before the
 * metered work runs, so overlapping calls cannot both spend. If work throws,
 * the used grant is marked `failed`; retrying creates a new pending attempt
 * and requires another explicit human approval. This deliberately treats a
 * thrown provider call as an ambiguous outcome (it may already have spent),
 * never as permission to retry automatically.
 */
export type ApprovalDecision = {
  approved: boolean;
  actor: string;
};

/** Deterministic approval id for one operation attempt of one paid call. */
export function approvalIdFor(
  call: PaidCall,
  operationId: string,
  attempt = 1,
): string {
  if (!operationId) throw new Error("Approval operationId is required.");
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error(`Approval attempt must be a positive integer: ${attempt}`);
  }
  return [
    call.provider,
    call.action,
    call.context.workspaceId ?? "_",
    call.context.sourceKey,
    call.estimateUsd.toFixed(6),
    operationId,
    String(attempt),
  ].map(part => encodeURIComponent(part || "_")).join(":");
}

function sameAttemptIdentity(record: ApprovalRecord, call: PaidCall, operationId: string): boolean {
  return record.operationId === operationId
    && record.provider === call.provider
    && record.action === call.action
    && record.context.sourceKey === call.context.sourceKey
    && record.context.workspaceId === call.context.workspaceId
    && record.estimateUsd === call.estimateUsd;
}

function latestAttempt(
  store: ApprovalStore,
  call: PaidCall,
  operationId: string,
): ApprovalRecord | undefined {
  return store.listApprovals()
    .filter(record => sameAttemptIdentity(record, call, operationId))
    .sort((a, b) => b.attempt - a.attempt)[0];
}

function callFromApproval(record: ApprovalRecord): PaidCall {
  return {
    context: { ...record.context },
    provider: record.provider,
    action: record.action,
    estimateUsd: record.estimateUsd,
  };
}

export function requestApproval(
  store: ApprovalStore,
  call: PaidCall,
  operationId: string,
  now = new Date(),
): ApprovalRecord {
  const id = approvalIdFor(call, operationId);
  const existing = store.getApproval(id);
  if (existing) return existing;
  const record: ApprovalRecord = {
    id,
    context: { ...call.context },
    provider: call.provider,
    action: call.action,
    estimateUsd: call.estimateUsd,
    operationId,
    attempt: 1,
    status: "pending",
    requestedAt: now.toISOString(),
  };
  store.putApproval(record);
  return record;
}

/**
 * Create the next pending attempt after a failed execution. This function is
 * idempotent, but it never approves the attempt: `decideApproval` remains the
 * explicit, workspace-authorized human decision.
 */
export function requestReapproval(
  store: ApprovalStore,
  previousAttemptId: string,
  now = new Date(),
): ApprovalRecord {
  const previous = store.getApproval(previousAttemptId);
  if (!previous) throw new Error(`Unknown approval: ${previousAttemptId}`);
  if (previous.status !== "failed") {
    throw new Error(
      `Approval ${previousAttemptId} is ${previous.status}; only a failed attempt can be re-approved.`,
    );
  }
  const attempt = previous.attempt + 1;
  const id = approvalIdFor(callFromApproval(previous), previous.operationId, attempt);
  const existing = store.getApproval(id);
  if (existing) return existing;
  const record: ApprovalRecord = {
    id,
    context: { ...previous.context },
    provider: previous.provider,
    action: previous.action,
    estimateUsd: previous.estimateUsd,
    operationId: previous.operationId,
    attempt,
    previousAttemptId: previous.id,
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
  if (record.status === "consumed" || record.status === "failed") {
    throw new Error(
      `Approval ${id} was already used by operation ${record.operationId}; request a new attempt instead.`,
    );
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
  /** Required idempotency scope for the surrounding paid operation. */
  operationId: string;
};

/** Fail-closed PaidCallGate backed by durable single-use attempts. */
export function createDurableApprovalGate(options: DurableApprovalGateOptions): PaidCallGate {
  const { store, operationId } = options;
  if (!operationId) throw new Error("Durable approval gate requires an operationId.");
  const now = options.now ?? (() => new Date());
  return async (call, work) => {
    let record = latestAttempt(store, call, operationId)
      ?? requestApproval(store, call, operationId, now());

    if (record.status === "failed") {
      record = requestReapproval(store, record.id, now());
    }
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
      throw new PaidCallDeniedError(
        `Approval ${record.id} already consumed by operation ${record.idempotencyKey ?? "unknown"}; refusing to re-spend.`,
        call.provider,
      );
    }
    if (record.status === "failed") {
      // requestReapproval above always returns pending; this is defensive.
      throw new PaidCallDeniedError(`Approval ${record.id} requires re-approval.`, call.provider);
    }

    // Approved: synchronously persist consumption before the first await.
    // Another in-flight caller therefore sees `consumed`, never `approved`.
    const consumed: ApprovalRecord = {
      ...record,
      status: "consumed",
      idempotencyKey: `${operationId}:attempt:${record.attempt}`,
      consumedAt: now().toISOString(),
    };
    store.putApproval(consumed);

    try {
      return (await work()).value;
    } catch (error) {
      // A used grant cannot be reused even when the provider reports a
      // transient error: the side effect may already have happened.
      store.putApproval({
        ...consumed,
        status: "failed",
        failedAt: now().toISOString(),
        failure: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };
}

/**
 * Reporting is explicitly estimated spend for successful consumed attempts,
 * not settled/actual spend. Failed attempts have ambiguous provider outcomes
 * and are intentionally not presented as settled charges.
 */
export function estimatedSpendByWorkspace(approvals: ApprovalRecord[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const record of approvals) {
    if (record.status !== "consumed") continue;
    const key: CostContext["workspaceId"] = record.context.workspaceId ?? "_";
    totals.set(key, (totals.get(key) ?? 0) + record.estimateUsd);
  }
  return totals;
}
