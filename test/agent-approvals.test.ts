import { describe, expect, it, vi } from "vitest";
import {
  approvalIdFor,
  createDurableApprovalGate,
  decideApproval,
  estimatedSpendByWorkspace,
  requestApproval,
  requestReapproval,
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

function setup(operationId = "op-1") {
  const store = new InMemoryApprovalStore();
  const now = () => new Date("2026-11-08T09:00:00.000Z");
  const gate = createDurableApprovalGate({ store, now, operationId });
  return { store, gate, now, operationId };
}

function approve(store: InMemoryApprovalStore, id: string) {
  return decideApproval(store, id, { approved: true, actor: "liam" });
}

describe("operation-scoped durable approvals", () => {
  it("first attempt records pending and never runs work", async () => {
    const { store, gate, operationId } = setup();
    const work = vi.fn(async () => ({ value: "ok" }));
    await expect(gate(call, work)).rejects.toSatisfy(isPaidCallDenied);
    expect(work).not.toHaveBeenCalled();

    const record = store.getApproval(approvalIdFor(call, operationId))!;
    expect(record).toMatchObject({
      status: "pending",
      operationId: "op-1",
      attempt: 1,
      estimateUsd: 0.02,
      provider: "firecrawl",
    });
  });

  it("repeated attempts and recurring schedules never share a pending/consumed grant", async () => {
    const { store, gate, operationId } = setup();
    await expect(gate(call, async () => ({ value: 1 }))).rejects.toThrow(/pending/);
    await expect(gate(call, async () => ({ value: 1 }))).rejects.toThrow(/pending/);
    expect(store.listApprovals()).toHaveLength(1);
    approve(store, approvalIdFor(call, operationId));
    await gate(call, async () => ({ value: "hour-1" }));

    const recurringOperation = "cron:ws-1:2026-11-08T10";
    const recurringGate = createDurableApprovalGate({ store, operationId: recurringOperation });
    await expect(recurringGate(call, async () => ({ value: "hour-2" })))
      .rejects.toThrow(/pending/);
    expect(store.listApprovals()).toHaveLength(2);
    expect(approvalIdFor(call, operationId)).not.toBe(approvalIdFor(call, recurringOperation));
  });

  it("denied approvals fail closed and never invoke work", async () => {
    const { store, gate, operationId } = setup();
    const id = requestApproval(store, call, operationId).id;
    decideApproval(store, id, { approved: false, actor: "liam" });
    const work = vi.fn(async () => ({ value: "ok" }));
    await expect(gate(call, work)).rejects.toThrow(/denied by liam/);
    expect(work).not.toHaveBeenCalled();
  });

  it("consumes approval before work and refuses crash replay", async () => {
    const { store, gate, operationId } = setup();
    const id = requestApproval(store, call, operationId).id;
    approve(store, id);
    const work = vi.fn(async () => ({ value: "ok", costUsd: 0.02 }));
    await expect(gate(call, work)).resolves.toBe("ok");
    expect(work).toHaveBeenCalledTimes(1);
    expect(store.getApproval(id)).toMatchObject({
      status: "consumed",
      idempotencyKey: "op-1:attempt:1",
      operationId: "op-1",
      attempt: 1,
    });

    await expect(gate(call, work)).rejects.toThrow(/already consumed/);
    expect(work).toHaveBeenCalledTimes(1);
    expect(() => decideApproval(store, id, { approved: false, actor: "liam" }))
      .toThrow(/already used/);
  });

  it("a second overlapping caller sees consumption before the first work settles", async () => {
    const { store, gate, operationId } = setup();
    approve(store, requestApproval(store, call, operationId).id);
    let finish!: (value: { value: string }) => void;
    const work = vi.fn(() => new Promise<{ value: string }>(resolve => { finish = resolve; }));
    const first = gate(call, work);

    await expect(gate(call, async () => ({ value: "duplicate" })))
      .rejects.toThrow(/already consumed/);
    expect(work).toHaveBeenCalledTimes(1);
    finish({ value: "first" });
    await expect(first).resolves.toBe("first");
  });

  it("marks a thrown call failed and requires a new explicit approval attempt", async () => {
    const { store, gate, operationId } = setup();
    const firstId = requestApproval(store, call, operationId).id;
    approve(store, firstId);
    const failedWork = vi.fn(async () => { throw new Error("upstream 503"); });
    await expect(gate(call, failedWork)).rejects.toThrow("upstream 503");
    expect(store.getApproval(firstId)).toMatchObject({
      status: "failed",
      attempt: 1,
      failure: "upstream 503",
      idempotencyKey: "op-1:attempt:1",
    });

    // No automatic re-spend: the retry only allocates pending attempt 2.
    const unexpectedWork = vi.fn(async () => ({ value: "should-not-run" }));
    await expect(gate(call, unexpectedWork)).rejects.toThrow(/pending/);
    expect(unexpectedWork).not.toHaveBeenCalled();
    const second = requestReapproval(store, firstId); // idempotent allocation
    expect(second).toMatchObject({
      attempt: 2,
      previousAttemptId: firstId,
      status: "pending",
      operationId: "op-1",
    });
    expect(second.id).toBe(approvalIdFor(call, operationId, 2));

    approve(store, second.id);
    const retryWork = vi.fn(async () => ({ value: "recovered" }));
    await expect(gate(call, retryWork)).resolves.toBe("recovered");
    expect(retryWork).toHaveBeenCalledTimes(1);
    expect(store.getApproval(second.id)!.status).toBe("consumed");
    expect(store.getApproval(firstId)!.status).toBe("failed");
  });

  it("does not allow re-approval of pending, consumed or denied attempts", async () => {
    const { store, gate, operationId } = setup();
    const id = requestApproval(store, call, operationId).id;
    expect(() => requestReapproval(store, id)).toThrow(/only a failed attempt/);
    approve(store, id);
    await gate(call, async () => ({ value: "ok" }));
    expect(() => requestReapproval(store, id)).toThrow(/only a failed attempt/);
  });

  it("different estimates create distinct approvals (no standing spend grant)", async () => {
    const { store, gate, operationId } = setup();
    approve(store, requestApproval(store, call, operationId).id);
    await gate(call, async () => ({ value: "ok" }));
    await expect(gate({ ...call, estimateUsd: 0.5 }, async () => ({ value: "ok" })))
      .rejects.toThrow(/Approval pending/);
    expect(store.listApprovals()).toHaveLength(2);
  });

  it("reports estimates only for successful consumed attempts, not failed ones", async () => {
    const { store, gate, operationId } = setup();
    const other: PaidCall = { ...call, action: "scrape", estimateUsd: 0.1 };
    const failedId = requestApproval(store, call, operationId).id;
    approve(store, failedId);
    await expect(gate(call, async () => { throw new Error("ambiguous"); })).rejects.toThrow();
    approve(store, requestApproval(store, other, operationId).id);
    await gate(other, async () => ({ value: "ok" }));

    expect(estimatedSpendByWorkspace(store.listApprovals()).get("ws-1")).toBeCloseTo(0.1);
  });
});
