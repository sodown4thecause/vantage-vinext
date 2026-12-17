import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolSet } from "ai";

const { planSeoResearchMock, runDataForSeoCapabilityMock } = vi.hoisted(() => ({
  planSeoResearchMock: vi.fn(),
  runDataForSeoCapabilityMock: vi.fn(),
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

vi.mock("@/lib/dataforseo/client", () => ({
  runDataForSeoCapability: (...args: unknown[]) =>
    runDataForSeoCapabilityMock(...args),
}));

import { SeoResearchUnsupportedError } from "@/lib/dataforseo/router";
import { createChatTools } from "@/lib/chat/tools";
import {
  memoryApprovalStore,
  resetMemoryApprovalStore,
} from "@/lib/chat/approval-store";
import {
  memoryProfileStore,
  resetMemoryProfileStore,
} from "@/lib/chat/profile-store";
import type { Passage, RetrievalResult } from "@/lib/rag/retrieve";
import type { SeoResearchPlan } from "@/lib/dataforseo/types";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";

type ExecuteTool = (
  input: unknown,
  options: { toolCallId?: string; messages?: unknown[] },
) => Promise<unknown>;

async function runTool(
  tools: ToolSet,
  name: string,
  input: unknown,
  options: { toolCallId?: string; messages?: unknown[] } = {
    toolCallId: "tool-call-1",
    messages: [],
  },
): Promise<unknown> {
  const selected = tools[name] as { execute?: ExecuteTool } | undefined;
  if (!selected?.execute) throw new Error(`Tool ${name} is missing execute`);
  return selected.execute(input, options);
}

const passage: Passage = {
  passageId: "p1",
  workspaceId: WS_A,
  evidenceId: "ev-1",
  contentHash: "hash-1",
  ordinal: 0,
  headingPath: "Pricing",
  text: "Starter plan costs $19 per month.",
  startOffset: 0,
  endOffset: 33,
  url: "https://example.com/pricing",
  score: 0.92,
  citation: "[1] https://example.com/pricing",
};

const retrievalOk: RetrievalResult = {
  passages: [passage],
  refused: false,
  rerank: "ok",
  dense: "ok",
};

const plan: SeoResearchPlan = {
  capabilities: ["keyword_gap"],
  estimateUsd: 0.05,
  tier: 1,
  reason: "template match for keyword gap",
};

beforeEach(() => {
  resetMemoryProfileStore();
  resetMemoryApprovalStore();
  planSeoResearchMock.mockReset();
  runDataForSeoCapabilityMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("save_workspace_profile tool", () => {
  it("merges a cleaned patch and ignores empty strings and arrays", async () => {
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "gtm",
      profileStore: memoryProfileStore,
    });

    const result = await runTool(tools, "save_workspace_profile", {
      product: "  Tracker ",
      audience: "Ops leads",
      competitors: [" Acme ", "", "Acme"],
      communities: [],
      topics: [" monitoring "],
      website: "",
    });

    expect(result).toMatchObject({
      product: "Tracker",
      audience: "Ops leads",
      competitors: ["Acme"],
      communities: [],
      topics: ["monitoring"],
      website: null,
    });
    expect(await memoryProfileStore.get(WS_A)).toMatchObject({
      product: "Tracker",
      audience: "Ops leads",
      competitors: ["Acme"],
      communities: [],
      topics: ["monitoring"],
      website: null,
    });
  });

  it("preserves existing product when only audience is sent", async () => {
    await memoryProfileStore.merge(WS_A, {
      product: "Tracker",
      audience: "Ops leads",
    });
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "geo",
      profileStore: memoryProfileStore,
    });

    const result = await runTool(tools, "save_workspace_profile", {
      audience: "Founders",
      product: "",
      competitors: [],
    });

    expect(result).toMatchObject({
      product: "Tracker",
      audience: "Founders",
      competitors: [],
    });
    expect(await memoryProfileStore.get(WS_A)).toMatchObject({
      product: "Tracker",
      audience: "Founders",
    });
  });
});

describe("retrieve_workspace_knowledge tool", () => {
  it("returns passages and citations from the injected retrieval", async () => {
    const retrieve = vi.fn(async () => retrievalOk);
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      retrieve,
    });

    const result = await runTool(tools, "retrieve_workspace_knowledge", {
      query: "pricing",
      limit: 5,
    });

    expect(retrieve).toHaveBeenCalledWith({
      workspaceId: WS_A,
      query: "pricing",
      limit: 5,
    });
    expect(result).toEqual({
      passages: [passage],
      refused: false,
      reason: undefined,
    });
  });

  it("passes a refusal through unchanged", async () => {
    const retrieve = vi.fn(
      async (): Promise<RetrievalResult> => ({
        passages: [],
        refused: true,
        reason: "no_evidence",
        rerank: "skipped",
        dense: "skipped",
      }),
    );
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      retrieve,
    });

    const result = await runTool(tools, "retrieve_workspace_knowledge", {
      query: "unknown topic",
    });

    expect(result).toEqual({
      passages: [],
      refused: true,
      reason: "no_evidence",
    });
  });

  it("maps retrieval errors to a safe message without raw provider details", async () => {
    const retrieve = vi.fn(async (): Promise<RetrievalResult> => {
      throw new Error("raw retrieval provider error");
    });
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      retrieve,
    });

    const result = await runTool(tools, "retrieve_workspace_knowledge", {
      query: "pricing",
    });

    expect(result).toEqual({
      passages: [],
      refused: true,
      reason: "retrieval_error",
      error: "Could not retrieve workspace knowledge.",
    });
  });

  it("always uses the session workspace, not a caller-supplied id", async () => {
    const retrieve = vi.fn(async () => retrievalOk);
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      retrieve,
    });

    await runTool(tools, "retrieve_workspace_knowledge", {
      query: "pricing",
      workspaceId: WS_B,
      limit: 3,
    });

    expect(retrieve).toHaveBeenCalledWith({
      workspaceId: WS_A,
      query: "pricing",
      limit: 3,
    });
  });
});

describe("seo_research tool", () => {
  it("creates a pending approval with estimate and never runs DataForSEO", async () => {
    await memoryProfileStore.merge(WS_A, {
      product: "Tracker",
      audience: "Ops leads",
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const createSpy = vi.spyOn(memoryApprovalStore, "create");
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      messageId: "msg-1",
    });

    const result = await runTool(
      tools,
      "seo_research",
      { question: "keyword gap for example.com" },
      { toolCallId: "sdk-call-9", messages: [] },
    );

    expect(planSeoResearchMock).toHaveBeenCalledWith(
      {
        question: "keyword gap for example.com",
        site: "https://example.com",
        market: "us",
      },
      undefined,
    );
    const pending = await memoryApprovalStore.findPending(WS_A);
    expect(pending).not.toBeNull();
    expect(pending).toMatchObject({
      messageId: "msg-1",
      toolCallId: "sdk-call-9",
      estimateUsd: 0.05,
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
    expect(result).toEqual({
      status: "pending_approval",
      approvalId: pending?.id,
      estimateUsd: 0.05,
      capabilities: ["keyword_gap"],
      endpoints: ["/v3/dataforseo_labs/google/domain_intersection/live"],
      reason: "template match for keyword gap",
      message: "Reply approve or deny to run this SEO research.",
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    createSpy.mockRestore();
    expect(runDataForSeoCapabilityMock).not.toHaveBeenCalled();
  });

  it("passes injected router deps to the planner", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    const routerDeps = {
      embed: vi.fn(async () => []),
    };
    planSeoResearchMock.mockResolvedValue(plan);
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      routerDeps,
      messageId: "msg-router",
    });

    await runTool(tools, "seo_research", { question: "backlink profile" });

    expect(planSeoResearchMock).toHaveBeenCalledWith(
      {
        question: "backlink profile",
        site: "https://example.com",
        market: "us",
      },
      routerDeps,
    );
  });

  it("prefers explicit site and market arguments over profile defaults", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      messageId: "msg-2",
    });

    await runTool(tools, "seo_research", {
      question: "serp snapshot",
      site: "https://other.example",
      market: "uk",
    });

    expect(planSeoResearchMock).toHaveBeenCalledWith(
      {
        question: "serp snapshot",
        site: "https://other.example",
        market: "uk",
      },
      undefined,
    );
  });

  it("returns an error asking for missing site or market without creating approval", async () => {
    planSeoResearchMock.mockResolvedValue(plan);
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      messageId: "msg-3",
    });

    const result = await runTool(tools, "seo_research", {
      question: "keyword gap for example.com",
    });

    expect(result).toMatchObject({ error: expect.stringMatching(/site/i) });
    expect(result).toMatchObject({ error: expect.stringMatching(/market/i) });
    expect(planSeoResearchMock).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("asks only for the missing field when the profile supplies the other", async () => {
    await memoryProfileStore.merge(WS_A, { website: "https://example.com" });
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      messageId: "msg-4",
    });

    const result = await runTool(tools, "seo_research", {
      question: "keyword gap for example.com",
    });

    const error = (result as { error: string }).error;
    expect(error).toMatch(/market/i);
    expect(error).not.toMatch(/site/i);
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("falls back to a generated tool call id when options lack one", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      messageId: "msg-5",
    });

    await runTool(
      tools,
      "seo_research",
      { question: "backlink profile" },
      { messages: [] },
    );

    const pending = await memoryApprovalStore.findPending(WS_A);
    expect(pending?.toolCallId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("returns the existing pending approval instead of creating another", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const createSpy = vi.spyOn(memoryApprovalStore, "create");
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      messageId: "msg-single-1",
    });

    const first = await runTool(tools, "seo_research", {
      question: "keyword gap for example.com",
    });
    planSeoResearchMock.mockClear();
    const second = await runTool(tools, "seo_research", {
      question: "backlink profile",
    });

    expect(first).toMatchObject({ status: "pending_approval" });
    expect(second).toMatchObject({
      status: "pending_approval",
      approvalId: (first as { approvalId: string }).approvalId,
      capabilities: ["keyword_gap"],
      endpoints: ["/v3/dataforseo_labs/google/domain_intersection/live"],
    });
    expect((second as { message: string }).message.toLowerCase()).toContain(
      "already",
    );
    expect(planSeoResearchMock).not.toHaveBeenCalled();
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect((await memoryApprovalStore.findPending(WS_A))?.id).toBe(
      (first as { approvalId: string }).approvalId,
    );
    createSpy.mockRestore();
  });

  it("returns a plain error object when planning is unsupported", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockRejectedValue(
      new SeoResearchUnsupportedError(
        "No reviewed SEO capability matches this request.",
      ),
    );
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      messageId: "msg-6",
    });

    const result = await runTool(tools, "seo_research", {
      question: "unclassified question",
    });

    expect(result).toEqual({
      error: "No reviewed SEO capability matches this request.",
    });
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("maps unknown planning errors to a safe message without provider details", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockRejectedValue(
      new Error("raw provider body with secret token"),
    );
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      messageId: "msg-7",
    });

    const result = await runTool(tools, "seo_research", {
      question: "unclassified question",
    });

    expect(result).toEqual({ error: "Could not plan SEO research." });
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});

describe("tool registration by lane", () => {
  it("registers only profile and retrieval tools on non-SEO lanes", async () => {
    for (const lane of ["gtm", "geo", "content"] as const) {
      const tools = await createChatTools({
        workspaceId: WS_A,
        lane,
        profileStore: memoryProfileStore,
        approvalStore: memoryApprovalStore,
        retrieve: vi.fn(async () => retrievalOk),
      });
      expect(Object.keys(tools).sort()).toEqual([
        "retrieve_workspace_knowledge",
        "save_workspace_profile",
      ]);
      expect("seo_research" in tools).toBe(false);
    }
  });

  it("registers seo_research on the SEO lane", async () => {
    const tools = await createChatTools({
      workspaceId: WS_A,
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      retrieve: vi.fn(async () => retrievalOk),
    });
    expect(Object.keys(tools).sort()).toEqual([
      "retrieve_workspace_knowledge",
      "save_workspace_profile",
      "seo_research",
    ]);
  });
});
