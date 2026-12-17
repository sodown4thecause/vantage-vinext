import type { PaidCallGate } from "@/lib/providers/paid-call";
import { consumeCharges, type ConsumeDeps } from "./usage";

/**
 * Paid-call gate that consumes a metered plan charge before the provider work
 * runs. Denial throws PlanLimitError before any paid call is made; calls with
 * no meter or no workspace pass through unchanged.
 */
export function createPlanCallGate(deps: ConsumeDeps = {}): PaidCallGate {
  return async (call, work) => {
    if (call.meter && call.context.workspaceId) {
      await consumeCharges(
        call.context.workspaceId,
        [{ key: call.meter.key, units: call.meter.units ?? 1 }],
        deps,
      );
    }
    return (await work()).value;
  };
}
