/**
 * Future Workers AI Gateway path for Clef Flash (#146).
 *
 * No gateway binding, model call or provisioning lives here. This module pins
 * the paid-call contract any future gateway adapter must use:
 *
 * - an explicit durable approval gate (`createDurableApprovalGate`) is
 *   required; a missing gate is rejected before any work runs;
 * - every call is scoped by a non-empty operation id and workspace id;
 * - the estimated cost is checked against a per-call budget cap before the
 *   approval gate sees it, and the settled cost is reconciled afterwards;
 * - pending/denied approvals and duplicate (already-consumed) approvals are
 *   rejected by the durable gate, so there is no ungated fallback path.
 *
 * Cost reconciliation returns the estimate/actual variance and whether the
 * settled cost stayed within the cap; persisting the report to a ledger is a
 * future step and is intentionally not implemented here.
 */

import type { PaidCall, PaidCallGate } from "@/lib/providers/paid-call";
import { PaidCallDeniedError } from "@/lib/providers/paid-call";

export const CLEF_FLASH_GATEWAY_PROVIDER = "workers-ai";
export const CLEF_FLASH_GATEWAY_ACTION = "clef-flash";

export type ClefFlashGatewayOptions<T> = {
  /** Built with createDurableApprovalGate({ store, operationId }). */
  gate: PaidCallGate | null | undefined;
  workspaceId: string;
  operationId: string;
  estimateUsd: number;
  budgetCapUsd: number;
  invoke: () => Promise<{ value: T; costUsd?: number }>;
};

export type ClefFlashCostReconciliation = {
  operationId: string;
  workspaceId: string;
  estimateUsd: number;
  actualCostUsd: number;
  budgetCapUsd: number;
  varianceUsd: number;
  withinBudget: boolean;
};

export type ClefFlashGatewayResult<T> = {
  value: T;
  reconciliation: ClefFlashCostReconciliation;
};

function nonEmpty(value: unknown, label: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(`Clef Flash gateway requires a non-empty ${label}.`);
  return text;
}

function nonNegativeFinite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`Clef Flash gateway requires a finite non-negative ${label}.`);
  }
  return value;
}

export async function runGatedClefFlash<T>(
  options: ClefFlashGatewayOptions<T>,
): Promise<ClefFlashGatewayResult<T>> {
  if (!options.gate || typeof options.gate !== "function") {
    throw new Error(
      "Clef Flash gateway requires an explicit paid-call gate; refusing ungated spend.",
    );
  }
  const operationId = nonEmpty(options.operationId, "operation id");
  const workspaceId = nonEmpty(options.workspaceId, "workspace id");
  const estimateUsd = nonNegativeFinite(options.estimateUsd, "estimate");
  const budgetCapUsd = nonNegativeFinite(options.budgetCapUsd, "budget cap");
  if (estimateUsd > budgetCapUsd) {
    throw new PaidCallDeniedError(
      `Clef Flash estimate $${estimateUsd.toFixed(6)} exceeds budget cap $${budgetCapUsd.toFixed(6)} for operation ${operationId}.`,
      CLEF_FLASH_GATEWAY_PROVIDER,
    );
  }

  const call: PaidCall = {
    context: { workspaceId, sourceKey: `clef-flash:${operationId}` },
    provider: CLEF_FLASH_GATEWAY_PROVIDER,
    action: CLEF_FLASH_GATEWAY_ACTION,
    estimateUsd,
  };

  const outcome = await options.gate(call, async () => {
    const invoked = await options.invoke();
    const settled =
      typeof invoked.costUsd === "number" &&
      Number.isFinite(invoked.costUsd) &&
      invoked.costUsd >= 0
        ? invoked.costUsd
        : estimateUsd;
    return { value: invoked, costUsd: settled };
  });

  const actualCostUsd =
    typeof outcome.costUsd === "number" &&
    Number.isFinite(outcome.costUsd) &&
    outcome.costUsd >= 0
      ? outcome.costUsd
      : estimateUsd;

  return {
    value: outcome.value,
    reconciliation: {
      operationId,
      workspaceId,
      estimateUsd,
      actualCostUsd,
      budgetCapUsd,
      varianceUsd: actualCostUsd - estimateUsd,
      withinBudget: actualCostUsd <= budgetCapUsd,
    },
  };
}
