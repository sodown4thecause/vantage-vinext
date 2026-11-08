import { describe, expect, it, vi } from "vitest";
import {
  approvalIdFor,
  createDurableApprovalGate,
  decideApproval,
  estimatedSpendByWorkspace,
  requestApproval,
} from "@/lib/agents/approvals";
import { InMemoryApprovalStore } from "@/lib/agents/store";
import type { PaidCall } from "@/lib/providers/paid-call";
import { isPaidCallDenied } from "@/lib/providers/paid-call";

const call: PaidCall = {
  context: { workspaceId: "ws-1", sourceKey: "forums" },
  provider: "firecrawl",
  action: "search",
  estimateUsd: 0.02,
};

function setup() {
  const store = new InMemoryApprovalStore();
  const now = () => new Date("2026-11-08T09:00:00.000Z");
  const gate = createDurableApprovalGate({ store, now, operationId: "op-1" });
  return { store, gate, now };
}

describe("durable approval gate", () => {
  it("first attempt records a pending approval with the estimate and never runs the work", async () => {
    const { store, gate } = setup();
    const work = vi.fn(async () => ({ value: "ok" }));
    await expect(gate(call, work)).rejects.toSatisfy(isPaidCallDenied);
    expect(work).not.toHaveBeenCalled();

    const record = store.getApproval(approvalIdFor(call))!;
    expect(record.status).toBe("pending");
    expect(record.estimateUsd).toBe(0.02);
    expect(record.provider).toBe("firecrawl");
    expect(record.context.workspaceId).toBe("ws-1");
  });

  it("repeated attempts reuse the same pending record (idempotent request)", async () => {
    const { store, gate } = setup();
    await expect(gate(call, async () => ({ value: 1 }))).rejects.toThrow();
    await expect(gate(call, async () => ({ value: 1 }))).rejects.toThrow();
    expect(store.listApprovals()).toHaveLength(1);
  });

  it("denied approvals fail closed forever", async () => {
    const { store, gate } = setup();
    requestApproval(store, call);
    decideApproval(store, approvalIdFor(call), { approved: false, actor: "liam" });
    const work = vi.fn(async () => ({ value: "ok" }));
    await expect(gate(call, work)).rejects.toThrow(/denied by liam/);
    expect(work).not.toHaveBeenCalled();
  });

  it("an approved record runs the work exactly once and is consumed", async () => {
    const { store, gate } = setup();
    requestApproval(store, call);
    decideApproval(store, approvalIdFor(call), { approved: true, actor: "liam" });

    const work = vi.fn(async () => ({ value: "ok", costUsd: 0.02 }));
    await expect(gate(call, work)).resolves.toBe("ok");
    expect(work).toHaveBeenCalledTimes(1);

    const consumed = store.getApproval(approvalIdFor(call))!;
    expect(consumed.status).toBe("consumed");
    expect(consumed.idempotencyKey).toBe("op-1");

    // Crash retry / replay: refuses to re-spend, never runs the work again.
    await expect(gate(call, work)).rejects.toThrow(/already consumed/);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("a consumed approval cannot be re-decided", async () => {
    const { store, gate } = setup();
    requestApproval(store, call);
    decideApproval(store, approvalIdFor(call), { approved: true, actor: "liam" });
    await gate(call, async () => ({ value: "ok" }));
    expect(() => decideApproval(store, approvalIdFor(call), { approved: false, actor: "liam" }))
      .toThrow(/already consumed/);
  });

  it("different estimates create distinct approvals (no standing spend grant)", async () => {
    const { store, gate } = setup();
    requestApproval(store, call);
    decideApproval(store, approvalIdFor(call), { approved: true, actor: "liam" });
    await gate(call, async () => ({ value: "ok" }));
    // A more expensive call is a new approval and starts pending again.
    await expect(gate({ ...call, estimateUsd: 0.5 }, async () => ({ value: "ok" })))
      .rejects.toThrow(/Approval pending/);
    expect(store.listApprovals()).toHaveLength(2);
  });

  it("estimatedSpendByWorkspace totals only consumed approvals", async () => {
    const { store, gate } = setup();
    requestApproval(store, call); // pending — not counted
    const other: PaidCall = { ...call, action: "scrape", estimateUsd: 0.1 };
    requestApproval(store, other);
    decideApproval(store, approvalIdFor(other), { approved: true, actor: "liam" });
    await gate(other, async () => ({ value: "ok" }));

    const totals = estimatedSpendByWorkspace(store.listApprovals());
    expect(totals.get("ws-1")).toBeCloseTo(0.1);
  });
});
