/**
 * Future Workers AI Gateway path for Clef Flash (#146).
 *
 * No gateway binding or model call exists yet. These tests pin the paid-call
 * contract that any future gateway adapter must satisfy: an explicit durable
 * approval gate, an operation id, a budget cap, and cost reconciliation. There
 * is no fallback to `ungatedPaidCall`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  approvalIdFor,
  createDurableApprovalGate,
  decideApproval,
  requestApproval,
} from "@/lib/agents/approvals";
import { InMemoryApprovalStore } from "@/lib/agents/store";
import { isPaidCallDenied, type PaidCall } from "@/lib/providers/paid-call";
import {
  CLEF_FLASH_GATEWAY_ACTION,
  CLEF_FLASH_GATEWAY_PROVIDER,
  runGatedClefFlash,
  type ClefFlashGatewayOptions,
} from "@/lib/gate/clef-flash-gateway";

function setup(estimateUsd = 0.002, budgetCapUsd = 0.01) {
  const store = new InMemoryApprovalStore();
  const now = () => new Date("2026-12-17T09:00:00.000Z");
  const gate = createDurableApprovalGate({ store, now, operationId: "op-clef-1" });
  const options = (overrides: Partial<ClefFlashGatewayOptions<string>> = {}) =>
    ({
      gate,
      workspaceId: "ws-1",
      operationId: "op-clef-1",
      estimateUsd,
      budgetCapUsd,
      invoke: vi.fn(async () => ({ value: "surface", costUsd: 0.0015 })),
      ...overrides,
    }) as ClefFlashGatewayOptions<string>;
  return { store, gate, now, options };
}

function paidCall(estimateUsd = 0.002): PaidCall {
  return {
    context: { workspaceId: "ws-1", sourceKey: "clef-flash:op-clef-1" },
    provider: CLEF_FLASH_GATEWAY_PROVIDER,
    action: CLEF_FLASH_GATEWAY_ACTION,
    estimateUsd,
  };
}

describe("gated Clef Flash gateway contract", () => {
  it("rejects a missing gate before any work is invoked (no ungated fallback)", async () => {
    const { options } = setup();
    const invoke = vi.fn(async () => ({ value: "surface", costUsd: 0.001 }));
    await expect(
      runGatedClefFlash(options({ gate: undefined as never, invoke })),
    ).rejects.toThrow(/gate/i);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("has no fallback to ungatedPaidCall in the module", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../lib/gate/clef-flash-gateway.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toContain("ungatedPaidCall");
  });

  it("rejects a missing or blank operation id and workspace id", async () => {
    const { options } = setup();
    const invoke = vi.fn(async () => ({ value: "surface", costUsd: 0.001 }));
    await expect(
      runGatedClefFlash(options({ operationId: "  ", invoke })),
    ).rejects.toThrow(/operation id/i);
    await expect(
      runGatedClefFlash(options({ workspaceId: "", invoke })),
    ).rejects.toThrow(/workspace/i);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("rejects an estimate over the budget cap before creating an approval", async () => {
    const { store, options } = setup(0.05, 0.01);
    const invoke = vi.fn(async () => ({ value: "surface", costUsd: 0.05 }));
    await expect(runGatedClefFlash(options({ invoke }))).rejects.toThrow(/budget cap/i);
    expect(invoke).not.toHaveBeenCalled();
    expect(store.listApprovals()).toHaveLength(0);
  });

  it("rejects pending approval without invoking the gateway", async () => {
    const { store, options } = setup();
    const invoke = vi.fn(async () => ({ value: "surface", costUsd: 0.0015 }));
    await expect(runGatedClefFlash(options({ invoke }))).rejects.toSatisfy(
      isPaidCallDenied,
    );
    expect(invoke).not.toHaveBeenCalled();
    const record = store.getApproval(approvalIdFor(paidCall()))!;
    expect(record.status).toBe("pending");
    expect(record.estimateUsd).toBe(0.002);
  });

  it("rejects denied approval without invoking the gateway", async () => {
    const { store, options } = setup();
    requestApproval(store, paidCall());
    decideApproval(store, approvalIdFor(paidCall()), { approved: false, actor: "liam" });
    const invoke = vi.fn(async () => ({ value: "surface", costUsd: 0.0015 }));
    await expect(runGatedClefFlash(options({ invoke }))).rejects.toThrow(/denied by liam/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("runs an approved call once, records operation id and reconciles cost", async () => {
    const { store, options } = setup();
    requestApproval(store, paidCall());
    decideApproval(store, approvalIdFor(paidCall()), { approved: true, actor: "liam" });
    const invoke = vi.fn(async () => ({ value: "surface", costUsd: 0.0015 }));
    const result = await runGatedClefFlash(options({ invoke }));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.value).toBe("surface");
    expect(result.reconciliation).toEqual({
      operationId: "op-clef-1",
      workspaceId: "ws-1",
      estimateUsd: 0.002,
      actualCostUsd: 0.0015,
      budgetCapUsd: 0.01,
      varianceUsd: -0.0005,
      withinBudget: true,
    });
    const consumed = store.getApproval(approvalIdFor(paidCall()))!;
    expect(consumed.status).toBe("consumed");
    expect(consumed.idempotencyKey).toBe("op-clef-1");
  });

  it("rejects duplicate spend after an approved call is consumed", async () => {
    const { store, options } = setup();
    requestApproval(store, paidCall());
    decideApproval(store, approvalIdFor(paidCall()), { approved: true, actor: "liam" });
    const invoke = vi.fn(async () => ({ value: "surface", costUsd: 0.0015 }));
    await runGatedClefFlash(options({ invoke }));
    await expect(runGatedClefFlash(options({ invoke }))).rejects.toThrow(/already consumed/);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("flags a settled cost above the budget cap in reconciliation", async () => {
    const { store, options } = setup(0.002, 0.003);
    requestApproval(store, paidCall());
    decideApproval(store, approvalIdFor(paidCall()), { approved: true, actor: "liam" });
    const invoke = vi.fn(async () => ({ value: "surface", costUsd: 0.004 }));
    const result = await runGatedClefFlash(options({ invoke }));
    expect(result.reconciliation.actualCostUsd).toBe(0.004);
    expect(result.reconciliation.withinBudget).toBe(false);
    expect(result.reconciliation.varianceUsd).toBeCloseTo(0.002);
  });

  it("falls back to the estimate in reconciliation when the gateway omits costUsd", async () => {
    const { store, options } = setup();
    requestApproval(store, paidCall());
    decideApproval(store, approvalIdFor(paidCall()), { approved: true, actor: "liam" });
    const invoke = vi.fn(async () => ({ value: "surface" }));
    const result = await runGatedClefFlash(options({ invoke }));
    expect(result.reconciliation.actualCostUsd).toBe(0.002);
    expect(result.reconciliation.varianceUsd).toBe(0);
  });
});
