import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { planSeoResearchMock } = vi.hoisted(() => ({
  planSeoResearchMock: vi.fn(),
}));

vi.mock("@/lib/dataforseo/router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/dataforseo/router")>();
  return {
    ...actual,
    planSeoResearch: (...args: Parameters<typeof actual.planSeoResearch>) =>
      planSeoResearchMock(...args),
  };
});

import { SeoResearchUnsupportedError } from "@/lib/dataforseo/router";
import {
  executeSeoResearchApproval,
  prepareSeoResearchApproval,
  type SeoApprovalDeps,
} from "@/lib/chat/approval";
import {
  memoryApprovalStore,
  resetMemoryApprovalStore,
  type ApprovalStore,
} from "@/lib/chat/approval-store";
import {
  memoryProfileStore,
  resetMemoryProfileStore,
} from "@/lib/chat/profile-store";
import type {
  DataForSeoCapabilityInput,
  DataForSeoCapabilityResult,
  DataForSeoObservation,
} from "@/lib/dataforseo/client";
import type { SeoResearchPlan, SeoResearchRequest } from "@/lib/dataforseo/types";
import type {
  DataForSeoBudgetReservation,
  RecordDataForSeoUsageInput,
} from "@/lib/dataforseo/usage";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";
const TOOL_CALL = "tool-1";

const request: SeoResearchRequest = {
  question: "keyword gap for example.com vs competitor.io",
  site: "https://example.com",
  market: "us",
};

const plan: SeoResearchPlan = {
  capabilities: ["keyword_volume", "serp_snapshot"],
  estimateUsd: 0.1,
  tier: 1,
  reason: "template match",
};

function observation(
  capability: DataForSeoObservation["capability"],
  costUsd: number,
): DataForSeoObservation {
  return {
    summary: `${capability} summary`,
    sourceUrl: "https://example.com/result",
    observedAt: "2026-12-17T12:00:00.000Z",
    capability,
    costUsd,
  };
}

function createDeps() {
  const assertBudget = vi.fn(
    async (
      _workspaceId: string,
      _estimateUsd: number,
    ): Promise<DataForSeoBudgetReservation | void> => undefined,
  );
  const runCapability = vi.fn(
    async (
      input: DataForSeoCapabilityInput,
    ): Promise<DataForSeoCapabilityResult> => ({
      observations: [observation(input.capability, 0.04)],
      costUsd: 0.04,
    }),
  );
  const persistObservations = vi.fn(
    async (_workspaceId: string, _observations: DataForSeoObservation[]) => {},
  );
  const recordUsage = vi.fn(
    async (_workspaceId: string, _input: RecordDataForSeoUsageInput) => {},
  );
  const markExecuted = vi.fn(
    async (...args: Parameters<ApprovalStore["markExecuted"]>) =>
      memoryApprovalStore.markExecuted(...args),
  );
  const markFailed = vi.fn(
    async (...args: Parameters<ApprovalStore["markFailed"]>) =>
      memoryApprovalStore.markFailed(...args),
  );
  const approvalStore: ApprovalStore = {
    ...memoryApprovalStore,
    markExecuted,
    markFailed,
  };

  return {
    approvalStore,
    assertBudget,
    runCapability,
    persistObservations,
    recordUsage,
    markExecuted,
    markFailed,
    deps: {
      approvalStore,
      profileStore: memoryProfileStore,
      assertBudget,
      runCapability,
      persistObservations,
      recordUsage,
      now: () => new Date("2026-12-17T12:00:00.000Z"),
    } satisfies SeoApprovalDeps,
  };
}

async function createPending(
  workspaceId = WS_A,
  toolCallId = TOOL_CALL,
  overrides: {
    request?: SeoResearchRequest;
    plan?: SeoResearchPlan;
    estimateUsd?: number;
  } = {},
) {
  const planValue = overrides.plan ?? plan;
  const requestValue = overrides.request ?? request;
  return memoryApprovalStore.create(workspaceId, {
    messageId: "msg-1",
    toolCallId,
    input: { request: requestValue, plan: planValue },
    estimateUsd: overrides.estimateUsd ?? planValue.estimateUsd,
  });
}

beforeEach(() => {
  resetMemoryApprovalStore();
  resetMemoryProfileStore();
  planSeoResearchMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("prepareSeoResearchApproval", () => {
  it("plans, records one pending approval, and returns a plain-text reason", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const createSpy = vi.spyOn(memoryApprovalStore, "create");

    const result = await prepareSeoResearchApproval({
      workspaceId: WS_A,
      messageId: "msg-1",
      toolCallId: TOOL_CALL,
      args: { question: "keyword gap for example.com" },
      deps: {
        approvalStore: memoryApprovalStore,
        profileStore: memoryProfileStore,
      },
    });

    expect(planSeoResearchMock).toHaveBeenCalledWith(
      {
        question: "keyword gap for example.com",
        site: "https://example.com",
        market: "us",
      },
      undefined,
    );
    const pending = await memoryApprovalStore.findPending(WS_A);
    expect(pending).toMatchObject({
      messageId: "msg-1",
      toolCallId: TOOL_CALL,
      estimateUsd: 0.1,
      status: "pending",
      input: {
        request: {
          question: "keyword gap for example.com",
          site: "https://example.com",
          market: "us",
        },
        plan,
      },
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("user-approval");
    if (result.status !== "user-approval") throw new Error("unexpected");
    expect(result.approval.id).toBe(pending?.id);
    expect(result.reason).toContain("/v3/keywords_data/google_ads/search_volume/live");
    expect(result.reason).toContain("/v3/serp/google/organic/live/advanced");
    expect(result.reason).toContain("keyword_volume");
    expect(result.reason).toContain("serp_snapshot");
    expect(result.reason).toContain("$0.10");
    expect(result.reason).toContain("approve");
    expect(result.reason).toContain("deny");
    expect(result.reason).toContain("template match");
  });

  it("reuses the stored plan for the same tool call without replanning", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const deps = {
      approvalStore: memoryApprovalStore,
      profileStore: memoryProfileStore,
    };
    const first = await prepareSeoResearchApproval({
      workspaceId: WS_A,
      messageId: "msg-1",
      toolCallId: TOOL_CALL,
      args: { question: "keyword gap for example.com" },
      deps,
    });
    planSeoResearchMock.mockClear();
    const createSpy = vi.spyOn(memoryApprovalStore, "create");
    const second = await prepareSeoResearchApproval({
      workspaceId: WS_A,
      messageId: "msg-1",
      toolCallId: TOOL_CALL,
      args: { question: "keyword gap for example.com" },
      deps,
    });

    expect(second).toEqual(first);
    expect(planSeoResearchMock).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("denies a new call while another approval is pending, without creating a row", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    await createPending(WS_A, "other-call");
    const createSpy = vi.spyOn(memoryApprovalStore, "create");

    const result = await prepareSeoResearchApproval({
      workspaceId: WS_A,
      messageId: "msg-2",
      toolCallId: TOOL_CALL,
      args: { question: "backlink profile" },
      deps: {
        approvalStore: memoryApprovalStore,
        profileStore: memoryProfileStore,
      },
    });

    expect(result.status).toBe("denied");
    if (result.status !== "denied") throw new Error("unexpected");
    expect(result.reason.toLowerCase()).toContain("already");
    expect(planSeoResearchMock).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).toMatchObject({
      toolCallId: "other-call",
    });
  });

  it("denies revalidation once the stored approval is no longer pending", async () => {
    const approval = await createPending();
    await memoryApprovalStore.decide(WS_A, approval.id, "approve");

    const result = await prepareSeoResearchApproval({
      workspaceId: WS_A,
      messageId: "msg-1",
      toolCallId: TOOL_CALL,
      args: { question: "keyword gap for example.com" },
      deps: {
        approvalStore: memoryApprovalStore,
        profileStore: memoryProfileStore,
      },
    });

    expect(result).toEqual({
      status: "denied",
      reason: "This SEO research approval is no longer pending.",
    });
  });

  it("asks for missing site or market without creating an approval", async () => {
    planSeoResearchMock.mockResolvedValue(plan);
    const result = await prepareSeoResearchApproval({
      workspaceId: WS_A,
      messageId: "msg-3",
      toolCallId: TOOL_CALL,
      args: { question: "keyword gap for example.com" },
      deps: {
        approvalStore: memoryApprovalStore,
        profileStore: memoryProfileStore,
      },
    });

    expect(result.status).toBe("denied");
    if (result.status !== "denied") throw new Error("unexpected");
    expect(result.reason).toMatch(/site/i);
    expect(result.reason).toMatch(/market/i);
    expect(planSeoResearchMock).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("asks only for the missing field when profile supplies the other", async () => {
    await memoryProfileStore.merge(WS_A, { website: "https://example.com" });
    const result = await prepareSeoResearchApproval({
      workspaceId: WS_A,
      messageId: "msg-4",
      toolCallId: TOOL_CALL,
      args: { question: "keyword gap for example.com" },
      deps: {
        approvalStore: memoryApprovalStore,
        profileStore: memoryProfileStore,
      },
    });

    expect(result.status).toBe("denied");
    if (result.status !== "denied") throw new Error("unexpected");
    expect(result.reason).toMatch(/market/i);
    expect(result.reason).not.toMatch(/site/i);
  });

  it("returns a safe denial when planning is unsupported or fails", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    const deps = {
      approvalStore: memoryApprovalStore,
      profileStore: memoryProfileStore,
    };
    planSeoResearchMock.mockRejectedValueOnce(
      new SeoResearchUnsupportedError(
        "No reviewed SEO capability matches this request.",
      ),
    );
    expect(
      await prepareSeoResearchApproval({
        workspaceId: WS_A,
        messageId: "msg-5",
        toolCallId: "call-unsupported",
        args: { question: "unclassified question" },
        deps,
      }),
    ).toEqual({
      status: "denied",
      reason: "No reviewed SEO capability matches this request.",
    });

    planSeoResearchMock.mockRejectedValueOnce(
      new Error("raw provider body with secret token"),
    );
    const failed = await prepareSeoResearchApproval({
      workspaceId: WS_A,
      messageId: "msg-6",
      toolCallId: "call-failed",
      args: { question: "unclassified question" },
      deps,
    });
    expect(failed).toEqual({
      status: "denied",
      reason: "Could not plan SEO research.",
    });
    expect(JSON.stringify(failed)).not.toContain("secret");
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });
});

describe("executeSeoResearchApproval", () => {
  it("claims the pending row, checks per-capability budget, executes in order, persists, records usage, and marks executed", async () => {
    const {
      deps,
      assertBudget,
      runCapability,
      persistObservations,
      recordUsage,
      markExecuted,
    } = createDeps();
    const approval = await createPending();
    const first = observation("keyword_volume", 0.04);
    const second = observation("serp_snapshot", 0.03);
    runCapability
      .mockResolvedValueOnce({ observations: [first], costUsd: 0.04 })
      .mockResolvedValueOnce({ observations: [second], costUsd: 0.03 });

    const result = await executeSeoResearchApproval({
      workspaceId: WS_A,
      toolCallId: TOOL_CALL,
      deps,
    });

    expect(result.status).toBe("approved");
    if (result.status !== "approved") throw new Error("expected approved");
    expect(result.observations).toEqual([first, second]);
    expect(result.message).toContain("Executed 2");
    expect(assertBudget).toHaveBeenCalledTimes(2);
    expect(assertBudget).toHaveBeenNthCalledWith(1, WS_A, 0.05);
    expect(assertBudget).toHaveBeenNthCalledWith(2, WS_A, 0.05);
    expect(runCapability).toHaveBeenCalledTimes(2);
    expect(runCapability).toHaveBeenNthCalledWith(1, {
      capability: "keyword_volume",
      site: request.site,
      market: request.market,
      question: request.question,
    });
    expect(runCapability).toHaveBeenNthCalledWith(2, {
      capability: "serp_snapshot",
      site: request.site,
      market: request.market,
      question: request.question,
    });
    expect(recordUsage).toHaveBeenCalledTimes(2);
    expect(recordUsage).toHaveBeenNthCalledWith(
      1,
      WS_A,
      expect.objectContaining<Partial<RecordDataForSeoUsageInput>>({
        capability: "keyword_volume",
        estimateUsd: 0.05,
        costUsd: 0.04,
      }),
    );
    expect(persistObservations).toHaveBeenCalledWith(WS_A, [first, second]);
    expect(markExecuted).toHaveBeenCalledWith(WS_A, approval.id, [first, second]);
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
    const executed = await memoryApprovalStore.findByToolCall(WS_A, TOOL_CALL);
    expect(executed?.status).toBe("executed");

    // Duplicate execution cannot spend twice.
    const duplicate = await executeSeoResearchApproval({
      workspaceId: WS_A,
      toolCallId: TOOL_CALL,
      deps,
    });
    expect(duplicate).toMatchObject({ status: "rejected" });
    expect(runCapability).toHaveBeenCalledTimes(2);
  });

  it("passes the atomic budget reservation id through to usage recording", async () => {
    const { deps, assertBudget, runCapability, recordUsage } = createDeps();
    await createPending();
    assertBudget.mockResolvedValueOnce({
      id: "budget-row",
      committedUsd: 0.05,
    });
    runCapability.mockResolvedValueOnce({
      observations: [observation("keyword_gap", 0.04)],
      costUsd: 0.04,
    });

    const result = await executeSeoResearchApproval({
      workspaceId: WS_A,
      toolCallId: TOOL_CALL,
      deps,
    });

    expect(result.status).toBe("approved");
    expect(recordUsage).toHaveBeenNthCalledWith(
      1,
      WS_A,
      expect.objectContaining<Partial<RecordDataForSeoUsageInput>>({
        capability: "keyword_volume",
        reservationId: "budget-row",
      }),
    );
    expect(recordUsage).toHaveBeenNthCalledWith(
      2,
      WS_A,
      expect.not.objectContaining({ reservationId: expect.anything() }),
    );
  });

  it("rejects execution when no approval matches the tool call", async () => {
    const { deps, assertBudget, runCapability } = createDeps();
    const result = await executeSeoResearchApproval({
      workspaceId: WS_A,
      toolCallId: "missing-call",
      deps,
    });
    expect(result.status).toBe("rejected");
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
  });

  it("marks failed and makes no provider call when the budget check fails", async () => {
    const { deps, assertBudget, runCapability, markFailed } = createDeps();
    const approval = await createPending();
    assertBudget.mockRejectedValueOnce(new Error("cap exceeded"));

    const result = await executeSeoResearchApproval({
      workspaceId: WS_A,
      toolCallId: TOOL_CALL,
      deps,
    });

    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error("expected failed");
    expect(result.message.toLowerCase()).toContain("budget");
    expect(runCapability).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(WS_A, approval.id);
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("stops before a later capability when rechecking the cap would exceed it", async () => {
    const { deps, assertBudget, runCapability, persistObservations, markFailed } =
      createDeps();
    const approval = await createPending();
    const first = observation("keyword_volume", 0.04);
    assertBudget
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("cap exceeded"));
    runCapability.mockResolvedValueOnce({ observations: [first], costUsd: 0.04 });

    const result = await executeSeoResearchApproval({
      workspaceId: WS_A,
      toolCallId: TOOL_CALL,
      deps,
    });

    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error("expected failed");
    expect(result.message.toLowerCase()).toContain("stopped");
    expect(assertBudget).toHaveBeenCalledTimes(2);
    expect(runCapability).toHaveBeenCalledTimes(1);
    expect(persistObservations).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(WS_A, approval.id);
  });

  it("keeps the honest failed result when markFailed itself fails", async () => {
    const { deps, assertBudget, runCapability, markFailed } = createDeps();
    await createPending();
    assertBudget.mockRejectedValueOnce(new Error("cap exceeded"));
    markFailed.mockRejectedValueOnce(new Error("store failed"));

    const result = await executeSeoResearchApproval({
      workspaceId: WS_A,
      toolCallId: TOOL_CALL,
      deps,
    });

    expect(result.status).toBe("failed");
    expect(runCapability).not.toHaveBeenCalled();
  });

  it("marks failed with an honest message and no invented observations when a provider call fails", async () => {
    const {
      deps,
      assertBudget,
      runCapability,
      persistObservations,
      recordUsage,
      markExecuted,
      markFailed,
    } = createDeps();
    const approval = await createPending();
    const first = observation("keyword_volume", 0.04);
    runCapability
      .mockResolvedValueOnce({ observations: [first], costUsd: 0.04 })
      .mockRejectedValueOnce(new Error("DataForSEO request failed"));

    const result = await executeSeoResearchApproval({
      workspaceId: WS_A,
      toolCallId: TOOL_CALL,
      deps,
    });

    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error("expected failed");
    expect(result.message.toLowerCase()).toContain("failed");
    expect("observations" in result).toBe(false);
    expect(assertBudget).toHaveBeenCalledTimes(2);
    expect(runCapability).toHaveBeenCalledTimes(2);
    expect(persistObservations).not.toHaveBeenCalled();
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(recordUsage).toHaveBeenCalledWith(
      WS_A,
      expect.objectContaining<Partial<RecordDataForSeoUsageInput>>({
        capability: "keyword_volume",
        estimateUsd: 0.05,
        costUsd: 0.04,
      }),
    );
    expect(markExecuted).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(WS_A, approval.id);
  });

  it("records usage for completed capabilities even when persistence fails", async () => {
    const {
      deps,
      assertBudget,
      runCapability,
      persistObservations,
      recordUsage,
      markExecuted,
      markFailed,
    } = createDeps();
    const approval = await createPending();
    const first = observation("keyword_volume", 0.04);
    const second = observation("serp_snapshot", 0.03);
    runCapability
      .mockResolvedValueOnce({ observations: [first], costUsd: 0.04 })
      .mockResolvedValueOnce({ observations: [second], costUsd: 0.03 });
    persistObservations.mockRejectedValueOnce(new Error("persist failed"));

    const result = await executeSeoResearchApproval({
      workspaceId: WS_A,
      toolCallId: TOOL_CALL,
      deps,
    });

    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error("expected failed");
    expect(result.message.toLowerCase()).toContain("failed");
    expect(assertBudget).toHaveBeenCalledTimes(2);
    expect(runCapability).toHaveBeenCalledTimes(2);
    expect(persistObservations).toHaveBeenCalledTimes(1);
    expect(recordUsage).toHaveBeenCalledTimes(2);
    expect(markExecuted).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(WS_A, approval.id);
  });

  it("cannot resolve another workspace's pending approval", async () => {
    const { deps, assertBudget, runCapability, persistObservations, recordUsage } =
      createDeps();
    await createPending(WS_A);

    const result = await executeSeoResearchApproval({
      workspaceId: WS_B,
      toolCallId: TOOL_CALL,
      deps,
    });

    expect(result.status).toBe("rejected");
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
    expect(persistObservations).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).not.toBeNull();
    expect(await memoryApprovalStore.findPending(WS_B)).toBeNull();
  });
});
