import { beforeEach, describe, expect, it } from "vitest";

import { requestApproval } from "@/lib/agents/approvals";
import type { PaidCall } from "@/lib/providers/paid-call";

import { getMemoryApprovalStore, resetMemoryApprovalsStore } from "@/lib/approvals/memory-service";
import { getApprovalsService } from "@/lib/approvals/service";
import { ApprovalServiceError } from "@/lib/approvals/types";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

const call = (workspaceId: string, sourceKey = "forums"): PaidCall => ({
  context: { workspaceId, sourceKey },
  provider: "firecrawl",
  action: "search",
  estimateUsd: 0.02,
});

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  resetMemoryApprovalsStore();
});

describe("approvals service", () => {
  it("returns an empty list for a workspace with no approvals", async () => {
    const service = getApprovalsService();
    expect(await service.list(DEV_WORKSPACE_ID)).toEqual([]);
  });

  it("lists only approvals belonging to the requested workspace", async () => {
    const store = getMemoryApprovalStore();
    requestApproval(store, call(DEV_WORKSPACE_ID));
    requestApproval(store, call(OTHER_WORKSPACE_ID));
    const service = getApprovalsService();
    const list = await service.list(DEV_WORKSPACE_ID);
    expect(list).toHaveLength(1);
    expect(list[0].workspaceId).toBe(DEV_WORKSPACE_ID);
  });

  it("sorts approvals newest-first by requestedAt", async () => {
    const store = getMemoryApprovalStore();
    requestApproval(store, call(DEV_WORKSPACE_ID, "forums"));
    const second: PaidCall = {
      context: { workspaceId: DEV_WORKSPACE_ID, sourceKey: "x" },
      provider: "firecrawl",
      action: "search",
      estimateUsd: 0.03,
    };
    requestApproval(store, second);
    const service = getApprovalsService();
    const list = await service.list(DEV_WORKSPACE_ID);
    expect(list).toHaveLength(2);
    expect(list[0].requestedAt >= list[1].requestedAt).toBe(true);
  });

  it("approves a pending approval and records the actor", async () => {
    const store = getMemoryApprovalStore();
    const record = requestApproval(store, call(DEV_WORKSPACE_ID));
    const service = getApprovalsService();
    const decided = await service.decide(DEV_WORKSPACE_ID, record.id, "approve", "dev-user");
    expect(decided.status).toBe("approved");
    expect(decided.actor).toBe("dev-user");
  });

  it("denies a pending approval", async () => {
    const store = getMemoryApprovalStore();
    const record = requestApproval(store, call(DEV_WORKSPACE_ID));
    const service = getApprovalsService();
    const decided = await service.decide(DEV_WORKSPACE_ID, record.id, "deny", "dev-user");
    expect(decided.status).toBe("denied");
  });

  it("throws not_found for an unknown approval id", async () => {
    const service = getApprovalsService();
    await expect(
      service.decide(DEV_WORKSPACE_ID, "does-not-exist", "approve", "dev-user"),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("throws not_found for an approval belonging to another workspace", async () => {
    const store = getMemoryApprovalStore();
    const record = requestApproval(store, call(OTHER_WORKSPACE_ID));
    const service = getApprovalsService();
    await expect(
      service.decide(DEV_WORKSPACE_ID, record.id, "approve", "dev-user"),
    ).rejects.toBeInstanceOf(ApprovalServiceError);
    await expect(
      service.decide(DEV_WORKSPACE_ID, record.id, "approve", "dev-user"),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("throws conflict when re-deciding a consumed approval", async () => {
    const store = getMemoryApprovalStore();
    const record = requestApproval(store, call(DEV_WORKSPACE_ID));
    const service = getApprovalsService();
    await service.decide(DEV_WORKSPACE_ID, record.id, "approve", "dev-user");
    const { createDurableApprovalGate } = await import("@/lib/agents/approvals");
    const gate = createDurableApprovalGate({ store, operationId: "op-1" });
    await gate(call(DEV_WORKSPACE_ID), async () => ({ value: "ok" }));
    await expect(
      service.decide(DEV_WORKSPACE_ID, record.id, "deny", "dev-user"),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("resetMemoryApprovalsStore clears state", () => {
    const store = getMemoryApprovalStore();
    requestApproval(store, call(DEV_WORKSPACE_ID));
    resetMemoryApprovalsStore();
    expect(getMemoryApprovalStore().listApprovals()).toHaveLength(0);
  });
});

