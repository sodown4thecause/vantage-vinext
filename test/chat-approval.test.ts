import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleApprovalReply, parseApprovalReply } from "@/lib/chat/approval";
import {
  memoryApprovalStore,
  resetMemoryApprovalStore,
  type ApprovalStore,
} from "@/lib/chat/approval-store";
import type {
  DataForSeoCapabilityInput,
  DataForSeoCapabilityResult,
  DataForSeoObservation,
} from "@/lib/dataforseo/client";
import type { SeoResearchPlan, SeoResearchRequest } from "@/lib/dataforseo/types";
import type { RecordDataForSeoUsageInput } from "@/lib/dataforseo/usage";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";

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
    async (_workspaceId: string, _estimateUsd: number) => {},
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
  const markExecuted = vi.fn(async (...args: Parameters<ApprovalStore["markExecuted"]>) =>
    memoryApprovalStore.markExecuted(...args),
  );
  const markFailed = vi.fn(async (...args: Parameters<ApprovalStore["markFailed"]>) =>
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
      assertBudget,
      runCapability,
      persistObservations,
      recordUsage,
      now: () => new Date("2026-12-17T12:00:00.000Z"),
    },
  };
}

async function createPending(
  workspaceId = WS_A,
  overrides: {
    request?: SeoResearchRequest;
    plan?: SeoResearchPlan;
    estimateUsd?: number;
  } = {},
) {
  const planValue = overrides.plan ?? plan;
  const requestValue = overrides.request ?? request;
  const approval = await memoryApprovalStore.create(workspaceId, {
    messageId: "msg-1",
    toolCallId: "tool-1",
    input: { request: requestValue, plan: planValue },
    estimateUsd: overrides.estimateUsd ?? planValue.estimateUsd,
  });
  return approval;
}

beforeEach(() => {
  resetMemoryApprovalStore();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseApprovalReply", () => {
  it.each([
    ["approve", "approve"],
    ["  APPROVE!  ", "approve"],
    ["Approve.", "approve"],
    ["deny", "deny"],
    ["  Deny? ", "deny"],
  ] as const)("parses %j as %s", (text, expected) => {
    expect(parseApprovalReply(text)).toBe(expected);
  });

  it.each(["", "   ", "approved", "please approve", "approve now", "hello"])(
    "returns null for %j",
    (text) => {
      expect(parseApprovalReply(text)).toBeNull();
    },
  );
});

describe("handleApprovalReply", () => {
  it("returns handled false when there is no pending approval", async () => {
    const { deps, assertBudget, runCapability, persistObservations, recordUsage } =
      createDeps();

    const result = await handleApprovalReply({
      workspaceId: WS_A,
      text: "approve",
      deps,
    });

    expect(result).toEqual({ handled: false });
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
    expect(persistObservations).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it("returns handled false when the reply is not approve or deny", async () => {
    const { deps, assertBudget, runCapability, persistObservations, recordUsage } =
      createDeps();
    await createPending();

    const result = await handleApprovalReply({
      workspaceId: WS_A,
      text: "What is our SEO gap?",
      deps,
    });

    expect(result).toEqual({ handled: false });
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
    expect(persistObservations).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).not.toBeNull();
  });

  it("denies without budget, provider, or persistence calls", async () => {
    const { deps, assertBudget, runCapability, persistObservations, recordUsage, markFailed } =
      createDeps();
    const approval = await createPending();
    const decideSpy = vi.spyOn(deps.approvalStore, "decide");

    const result = await handleApprovalReply({
      workspaceId: WS_A,
      text: " DENY. ",
      deps,
    });

    expect(result).toEqual({
      handled: true,
      status: "denied",
      message: "Denied. No DataForSEO request was made.",
    });
    expect(decideSpy).toHaveBeenCalledWith(WS_A, approval.id, "deny");
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
    expect(persistObservations).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
    expect(markFailed).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("approves, checks the cap before every capability, runs them in order, persists, records usage, and executes once", async () => {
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

    const result = await handleApprovalReply({
      workspaceId: WS_A,
      text: "APPROVE",
      deps,
    });

    expect(result.handled).toBe(true);
    if (!result.handled) throw new Error("expected handled result");
    expect(result.status).toBe("approved");
    expect(result.observations).toEqual([first, second]);
    expect(result.message.toLowerCase()).toContain("seo");

    expect(assertBudget).toHaveBeenCalledTimes(2);
    expect(assertBudget).toHaveBeenNthCalledWith(1, WS_A, 0.05);
    expect(assertBudget).toHaveBeenNthCalledWith(2, WS_A, 0.05);
    expect(assertBudget.mock.invocationCallOrder[0]).toBeLessThan(
      runCapability.mock.invocationCallOrder[0]!,
    );
    expect(assertBudget.mock.invocationCallOrder[1]).toBeGreaterThan(
      recordUsage.mock.invocationCallOrder[0]!,
    );
    expect(assertBudget.mock.invocationCallOrder[1]).toBeLessThan(
      runCapability.mock.invocationCallOrder[1]!,
    );
    expect(runCapability).toHaveBeenCalledTimes(2);
    expect(
      runCapability.mock.calls.map(
        ([input]) => (input as DataForSeoCapabilityInput).capability,
      ),
    ).toEqual(["keyword_volume", "serp_snapshot"]);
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

    expect(persistObservations).toHaveBeenCalledTimes(1);
    expect(persistObservations).toHaveBeenCalledWith(WS_A, [first, second]);
    expect(persistObservations.mock.invocationCallOrder[0]).toBeGreaterThan(
      recordUsage.mock.invocationCallOrder[1]!,
    );
    expect(recordUsage.mock.invocationCallOrder[0]).toBeGreaterThan(
      runCapability.mock.invocationCallOrder[0]!,
    );
    expect(recordUsage.mock.invocationCallOrder[0]).toBeLessThan(
      runCapability.mock.invocationCallOrder[1]!,
    );
    expect(recordUsage.mock.invocationCallOrder[1]).toBeGreaterThan(
      runCapability.mock.invocationCallOrder[1]!,
    );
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
    expect(recordUsage).toHaveBeenNthCalledWith(
      2,
      WS_A,
      expect.objectContaining<Partial<RecordDataForSeoUsageInput>>({
        capability: "serp_snapshot",
        estimateUsd: 0.05,
        costUsd: 0.03,
      }),
    );
    expect(markExecuted).toHaveBeenCalledTimes(1);
    expect(markExecuted).toHaveBeenCalledWith(WS_A, approval.id, [first, second]);

    const secondReply = await handleApprovalReply({
      workspaceId: WS_A,
      text: "approve",
      deps,
    });
    expect(secondReply).toEqual({ handled: false });
    expect(assertBudget).toHaveBeenCalledTimes(2);
    expect(runCapability).toHaveBeenCalledTimes(2);
    expect(persistObservations).toHaveBeenCalledTimes(1);
    expect(recordUsage).toHaveBeenCalledTimes(2);
    expect(markExecuted).toHaveBeenCalledTimes(1);
  });

  it("marks failed and makes no provider call when the budget check fails", async () => {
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
    assertBudget.mockRejectedValueOnce(
      new Error("DataForSEO daily cap exceeded"),
    );

    const result = await handleApprovalReply({
      workspaceId: WS_A,
      text: "approve",
      deps,
    });

    expect(result.handled).toBe(true);
    if (!result.handled) throw new Error("expected handled result");
    expect(result.status).toBe("failed");
    expect(result.message.toLowerCase()).toMatch(/budget|cap/);
    expect(result.message.toLowerCase()).toContain("no dataforseo request");
    expect(result.observations).toBeUndefined();
    expect(assertBudget).toHaveBeenCalledWith(WS_A, 0.05);
    expect(runCapability).not.toHaveBeenCalled();
    expect(persistObservations).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
    expect(markExecuted).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(WS_A, approval.id);
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("stops before a later capability when rechecking the cap would exceed it", async () => {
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
    let spent = 0.95;
    assertBudget.mockImplementation(async (_workspaceId, estimateUsd) => {
      if (spent + estimateUsd > 1) throw new Error("DataForSEO daily cap exceeded");
    });
    recordUsage.mockImplementation(async (_workspaceId, input) => {
      spent += input.costUsd;
    });
    runCapability.mockImplementation(async (input) => ({
      observations: [observation(input.capability, 0.04)],
      costUsd: 0.04,
    }));

    const result = await handleApprovalReply({
      workspaceId: WS_A,
      text: "approve",
      deps,
    });

    expect(result.handled).toBe(true);
    if (!result.handled) throw new Error("expected handled result");
    expect(result.status).toBe("failed");
    expect(result.message.toLowerCase()).toMatch(/budget|cap/);
    expect(result.observations).toBeUndefined();
    expect(assertBudget).toHaveBeenCalledTimes(2);
    expect(runCapability).toHaveBeenCalledTimes(1);
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(persistObservations).not.toHaveBeenCalled();
    expect(markExecuted).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(WS_A, approval.id);
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("keeps the honest failed result when markFailed itself fails", async () => {
    const { deps, runCapability, markFailed } = createDeps();
    await createPending();
    runCapability.mockRejectedValueOnce(new Error("DataForSEO request failed"));
    markFailed.mockRejectedValueOnce(new Error("store unavailable"));

    const result = await handleApprovalReply({
      workspaceId: WS_A,
      text: "approve",
      deps,
    });

    expect(result.handled).toBe(true);
    if (!result.handled) throw new Error("expected handled result");
    expect(result.status).toBe("failed");
    expect(result.message.toLowerCase()).toContain("failed");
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

    const result = await handleApprovalReply({
      workspaceId: WS_A,
      text: "approve",
      deps,
    });

    expect(result.handled).toBe(true);
    if (!result.handled) throw new Error("expected handled result");
    expect(result.status).toBe("failed");
    expect(result.message.toLowerCase()).toContain("failed");
    expect(result.observations).toBeUndefined();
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
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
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

    const result = await handleApprovalReply({
      workspaceId: WS_A,
      text: "approve",
      deps,
    });

    expect(result.handled).toBe(true);
    if (!result.handled) throw new Error("expected handled result");
    expect(result.status).toBe("failed");
    expect(result.message.toLowerCase()).toContain("failed");
    expect(result.observations).toBeUndefined();
    expect(assertBudget).toHaveBeenCalledTimes(2);
    expect(runCapability).toHaveBeenCalledTimes(2);
    expect(persistObservations).toHaveBeenCalledTimes(1);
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
    expect(recordUsage).toHaveBeenNthCalledWith(
      2,
      WS_A,
      expect.objectContaining<Partial<RecordDataForSeoUsageInput>>({
        capability: "serp_snapshot",
        estimateUsd: 0.05,
        costUsd: 0.03,
      }),
    );
    expect(markExecuted).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(WS_A, approval.id);
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("cannot resolve another workspace's pending approval", async () => {
    const { deps, assertBudget, runCapability, persistObservations, recordUsage } =
      createDeps();
    await createPending(WS_A);

    const result = await handleApprovalReply({
      workspaceId: WS_B,
      text: "approve",
      deps,
    });

    expect(result).toEqual({ handled: false });
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
    expect(persistObservations).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).not.toBeNull();
    expect(await memoryApprovalStore.findPending(WS_B)).toBeNull();
  });
});
