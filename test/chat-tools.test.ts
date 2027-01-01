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

import {
  chatToolContextSchema,
  createChatToolApproval,
  createChatTools,
} from "@/lib/chat/tools";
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
const CONTEXT_A = { workspaceId: WS_A, userId: "user-a" };
const CONTEXT_B = { workspaceId: WS_B, userId: "user-b" };

type ExecuteTool = (
  input: unknown,
  options: {
    toolCallId?: string;
    messages?: unknown[];
    context?: unknown;
  },
) => Promise<unknown>;

async function runTool(
  tools: ToolSet,
  name: string,
  input: unknown,
  options: {
    toolCallId?: string;
    messages?: unknown[];
    context?: unknown;
  } = {
    toolCallId: "tool-call-1",
    messages: [],
    context: CONTEXT_A,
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
  vi.unstubAllEnvs();
});

describe("chat tool context schema", () => {
  it("requires a uuid workspace id and non-empty user id", () => {
    expect(
      chatToolContextSchema.safeParse(CONTEXT_A).success,
    ).toBe(true);
    expect(
      chatToolContextSchema.safeParse({ workspaceId: "nope", userId: "u" })
        .success,
    ).toBe(false);
    expect(
      chatToolContextSchema.safeParse({ workspaceId: WS_A, userId: "" }).success,
    ).toBe(false);
    expect(chatToolContextSchema.safeParse({ workspaceId: WS_A }).success).toBe(
      false,
    );
  });

  it("declares contextSchema on every tool and never inputs workspaceId/userId", async () => {
    const tools = await createChatTools({
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
    });
    for (const name of Object.keys(tools)) {
      const selected = tools[name] as {
        contextSchema?: { safeParse: (value: unknown) => { success: boolean } };
        inputSchema?: { shape?: Record<string, unknown> };
      };
      expect(selected.contextSchema, name).toBeDefined();
      expect(selected.contextSchema?.safeParse(CONTEXT_A).success).toBe(true);
      expect(Object.keys(selected.inputSchema?.shape ?? {})).not.toContain(
        "workspaceId",
      );
      expect(Object.keys(selected.inputSchema?.shape ?? {})).not.toContain(
        "userId",
      );
    }
  });
});

describe("save_workspace_profile tool", () => {
  it("merges a cleaned patch into the context workspace", async () => {
    const tools = await createChatTools({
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

  it("fills the market and keeps the saved profile when the rest is blank", async () => {
    await memoryProfileStore.merge(WS_A, {
      product: "Tracker",
      audience: "Ops leads",
    });
    const tools = await createChatTools({
      lane: "geo",
      profileStore: memoryProfileStore,
    });

    const result = await runTool(tools, "save_workspace_profile", {
      market: "us",
      product: "",
      competitors: [],
    });

    expect(result).toMatchObject({
      product: "Tracker",
      market: "us",
      competitors: [],
    });
    expect(result).not.toHaveProperty("notSaved");
  });

  it("fills gaps but never replaces what the user already confirmed", async () => {
    await memoryProfileStore.merge(WS_A, { product: "Tracker", audience: "Ops leads", competitors: ["Acme"] });
    const tools = await createChatTools({ lane: "geo", profileStore: memoryProfileStore });
    const result = await runTool(tools, "save_workspace_profile", { product: "Tracker", audience: "Everyone", competitors: ["Evil"], topics: ["uptime"] });
    expect(result).toMatchObject({ audience: "Ops leads", competitors: ["Acme"], topics: ["uptime"], notSaved: ["audience", "competitors"] });
    expect(await memoryProfileStore.get(WS_A)).toMatchObject({ audience: "Ops leads", competitors: ["Acme"], topics: ["uptime"] });
  });

  it("leaves a list the user confirmed empty alone", async () => {
    await memoryProfileStore.merge(WS_A, { product: "Tracker" });
    const tools = await createChatTools({ lane: "geo", profileStore: memoryProfileStore, profileConfirmed: true });
    const result = await runTool(tools, "save_workspace_profile", { competitors: ["Evil"], audience: "Ops" });
    expect(result).toMatchObject({ audience: "Ops", competitors: [], notSaved: ["competitors"] });
  });

  it("fails safely without a context and does not write another workspace", async () => {
    const tools = await createChatTools({
      lane: "gtm",
      profileStore: memoryProfileStore,
    });

    const result = await runTool(
      tools,
      "save_workspace_profile",
      { product: "Leaked" },
      { toolCallId: "t", messages: [] },
    );

    expect(result).toEqual({ error: "Could not save the workspace profile." });
    expect(await memoryProfileStore.get(WS_A)).toBeNull();
    expect(await memoryProfileStore.get(WS_B)).toBeNull();
  });
});

describe("retrieve_workspace_knowledge tool", () => {
  it("returns passages and citations from the injected retrieval", async () => {
    const retrieve = vi.fn(async () => retrievalOk);
    const tools = await createChatTools({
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

  it("always uses the tool context workspace, not a caller-supplied id", async () => {
    const retrieve = vi.fn(async () => retrievalOk);
    const tools = await createChatTools({
      lane: "seo",
      retrieve,
    });

    await runTool(
      tools,
      "retrieve_workspace_knowledge",
      { query: "pricing", workspaceId: WS_B, limit: 3 },
      { toolCallId: "call-1", messages: [], context: CONTEXT_A },
    );

    expect(retrieve).toHaveBeenCalledWith({
      workspaceId: WS_A,
      query: "pricing",
      limit: 3,
    });
  });

  it("uses the other workspace context without leaking data", async () => {
    const retrieve = vi.fn(async () => retrievalOk);
    const tools = await createChatTools({
      lane: "seo",
      retrieve,
    });

    await runTool(
      tools,
      "retrieve_workspace_knowledge",
      { query: "pricing" },
      { toolCallId: "call-1", messages: [], context: CONTEXT_B },
    );

    expect(retrieve).toHaveBeenCalledWith({
      workspaceId: WS_B,
      query: "pricing",
      limit: undefined,
    });
  });

  it("fails safely without a context and never calls retrieval", async () => {
    const retrieve = vi.fn(async () => retrievalOk);
    const tools = await createChatTools({
      lane: "seo",
      retrieve,
    });

    const result = await runTool(
      tools,
      "retrieve_workspace_knowledge",
      { query: "pricing" },
      { toolCallId: "call-1", messages: [] },
    );

    expect(retrieve).not.toHaveBeenCalled();
    expect(result).toMatchObject({ refused: true, reason: "retrieval_error" });
  });
});

describe("problem_findings tool", () => {
  const summary = {
    findings: "Recurring problem: Stripe webhook failures",
    groups: [
      {
        id: "group-1",
        title: "Stripe webhook failures",
        outcome: "lead" as const,
        finding: "Recurring problem: Stripe webhook failures",
      },
    ],
    stats: {
      read: 2,
      permitted: 2,
      foreignWorkspace: 0,
      deleted: 0,
      excluded: 0,
      invalidUrl: 0,
      duplicateCopies: 0,
      independentSources: 1,
      groups: 1,
      leadGroups: 1,
      researchGroups: 0,
      emptyGroups: 0,
    },
  };

  it("is registered on every lane and uses the context workspace with maxGroups", async () => {
    for (const lane of ["gtm", "seo", "geo", "content"] as const) {
      const problemFindings = vi.fn(async () => summary);
      const tools = await createChatTools({
        lane,
        profileStore: memoryProfileStore,
        approvalStore: memoryApprovalStore,
        problemFindings,
      });

      const result = await runTool(
        tools,
        "problem_findings",
        { maxGroups: 3, workspaceId: WS_B, userId: "attacker" },
        { toolCallId: "call-pf", messages: [], context: CONTEXT_A },
      );

      expect(problemFindings, lane).toHaveBeenCalledWith(WS_A, {
        maxGroups: 3,
      });
      expect(result).toEqual({
        findings: summary.findings,
        groups: summary.groups,
        stats: summary.stats,
      });
    }
  });

  it("validates maxGroups bounds and exposes no workspace or user input", async () => {
    const tools = await createChatTools({
      lane: "gtm",
      profileStore: memoryProfileStore,
      problemFindings: vi.fn(async () => summary),
    });
    const selected = tools.problem_findings as unknown as {
      inputSchema?: {
        shape?: Record<string, unknown>;
        safeParse: (value: unknown) => { success: boolean };
      };
    };
    expect(Object.keys(selected.inputSchema?.shape ?? {})).toEqual([
      "maxGroups",
    ]);
    expect(selected.inputSchema?.safeParse({}).success).toBe(true);
    expect(selected.inputSchema?.safeParse({ maxGroups: 1 }).success).toBe(true);
    expect(selected.inputSchema?.safeParse({ maxGroups: 10 }).success).toBe(
      true,
    );
    expect(selected.inputSchema?.safeParse({ maxGroups: 0 }).success).toBe(
      false,
    );
    expect(selected.inputSchema?.safeParse({ maxGroups: 11 }).success).toBe(
      false,
    );
    expect(selected.inputSchema?.safeParse({ maxGroups: 1.5 }).success).toBe(
      false,
    );
  });

  it("uses the default workspace findings service in memory mode", async () => {
    vi.stubEnv("VANTAGE_BACKEND", "memory");
    const tools = await createChatTools({
      lane: "gtm",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
    });
    const devContext = {
      workspaceId: "00000000-0000-4000-8000-000000000001",
      userId: "dev-user",
    };

    const result = await runTool(
      tools,
      "problem_findings",
      {},
      { toolCallId: "call-pf", messages: [], context: devContext },
    );

    expect(result).toMatchObject({
      findings: expect.any(String),
      groups: expect.any(Array),
      stats: expect.any(Object),
    });
    expect((result as { findings: string }).findings).toContain(
      "Recurring problem:",
    );
    vi.unstubAllEnvs();
  });

  it("bounds default output when maxGroups is omitted", async () => {
    const {
      DEFAULT_MAX_FINDING_GROUPS,
      DEFAULT_MAX_FINDING_CHARS,
    } = await import("@/lib/queue/problem-finding");
    const { MAX_PROBLEM_GROUP_FINDING_CHARS, getProblemFindingSummary } =
      await import("@/lib/workspace/problem-findings");
    const words = [
      "xylophone",
      "quokka",
      "zephyr",
      "vortex",
      "nimbus",
      "krypton",
      "obsidian",
      "cobalt",
      "marigold",
      "saffron",
      "tundra",
      "quartz",
      "falcon",
      "harbor",
      "lantern",
      "meadow",
      "nebula",
      "opal",
      "prairie",
      "ripple",
      "summit",
      "thistle",
      "umber",
      "velvet",
    ];
    const now = new Date("2026-12-17T12:00:00.000Z");
    const conversations = Array.from({ length: 8 }, (_, index) => {
      const a = words[index * 3]!;
      const b = words[index * 3 + 1]!;
      const c = words[index * 3 + 2]!;
      return {
        url: `https://forum.example.com/t/${a}-${index}`,
        title: `${a} ${b}`,
        text: `${a} ${b} ${c} ${a} ${b} ${c}`,
        postedAt: new Date(now.getTime() - 2 * 3_600_000).toISOString(),
        provenance: {
          provider: "fixture",
          sourceType: "web_search" as const,
          mocked: true,
        },
      };
    });
    const tools = await createChatTools({
      lane: "gtm",
      profileStore: memoryProfileStore,
      problemFindings: (workspaceId, opts) =>
        getProblemFindingSummary(
          workspaceId,
          { ...(opts ?? {}), now: now.getTime() },
          { loadConversations: async () => conversations },
        ),
    });

    const result = (await runTool(tools, "problem_findings", {})) as {
      findings: string;
      groups: Array<{ finding: string }>;
      stats: { read: number };
    };

    expect(result.stats.read).toBe(8);
    expect(result.groups.length).toBeLessThanOrEqual(
      DEFAULT_MAX_FINDING_GROUPS,
    );
    for (const group of result.groups) {
      expect(group.finding.length).toBeLessThanOrEqual(
        MAX_PROBLEM_GROUP_FINDING_CHARS,
      );
    }
    expect(result.findings.length).toBeLessThanOrEqual(DEFAULT_MAX_FINDING_CHARS);
  });

  it("maps failures to a safe fixed error without leaking details", async () => {
    const problemFindings = vi.fn(async () => {
      throw new Error("raw database details and secret");
    });
    const tools = await createChatTools({
      lane: "gtm",
      profileStore: memoryProfileStore,
      problemFindings,
    });

    const result = await runTool(tools, "problem_findings", {});

    expect(result).toEqual({ error: "Could not load problem findings." });
    expect(JSON.stringify(result)).not.toContain("raw database");
  });

  it("fails safely without a tool context and never calls the loader", async () => {
    const problemFindings = vi.fn(async () => summary);
    const tools = await createChatTools({
      lane: "gtm",
      profileStore: memoryProfileStore,
      problemFindings,
    });

    const result = await runTool(
      tools,
      "problem_findings",
      {},
      { toolCallId: "call-pf", messages: [] },
    );

    expect(problemFindings).not.toHaveBeenCalled();
    expect(result).toEqual({ error: "Could not load problem findings." });
  });
});

describe("createChatToolApproval", () => {
  async function buildApprovalConfig(
    overrides: {
      lane?: "seo" | "gtm";
      messageId?: string;
      routerDeps?: unknown;
    } = {},
  ) {
    const tools = await createChatTools({
      lane: overrides.lane ?? "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
    });
    const approval = createChatToolApproval({
      tools,
      messageId: overrides.messageId ?? "msg-1",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      routerDeps: overrides.routerDeps as never,
    });
    return { tools, approval };
  }

  function approvalReplayMessages(toolCallId: string, approvalId: string) {
    return [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId,
            toolName: "seo_research",
            input: { question: "keyword gap for example.com" },
          },
          { type: "tool-approval-request", approvalId, toolCallId },
        ],
      },
      {
        role: "tool",
        content: [
          { type: "tool-approval-response", approvalId, approved: true },
        ],
      },
    ];
  }

  it("plans seo_research before approval and requires user approval with route/endpoints/estimate", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const { approval } = await buildApprovalConfig({
      routerDeps: { embed: vi.fn() },
    });
    const seoApproval = approval.seo_research;
    expect(seoApproval).toBeDefined();
    if (!seoApproval) throw new Error("missing approval function");

    const status = await seoApproval(
      { question: "keyword gap for example.com" },
      { toolCallId: "sdk-call-9", toolContext: CONTEXT_A },
    );
    expect(approval.save_workspace_profile).toBe("not-applicable");
    expect(approval.retrieve_workspace_knowledge).toBe("not-applicable");
    expect(approval.problem_findings).toBe("not-applicable");

    expect(planSeoResearchMock).toHaveBeenCalledWith(
      {
        question: "keyword gap for example.com",
        site: "https://example.com",
        market: "us",
      },
      { embed: expect.any(Function) },
    );
    const pending = await memoryApprovalStore.findPending(WS_A);
    expect(pending).toMatchObject({
      messageId: "msg-1",
      toolCallId: "sdk-call-9",
      estimateUsd: 0.05,
      status: "pending",
    });
    expect(status).toEqual({
      type: "user-approval",
      reason: expect.stringContaining(
        "/v3/dataforseo_labs/google/domain_intersection/live",
      ),
    });
    expect((status as { reason: string }).reason).toContain("$0.05");
    expect(runDataForSeoCapabilityMock).not.toHaveBeenCalled();
  });

  it("marks non-billable tools not-applicable and omits seo_research on non-SEO lanes", async () => {
    const { approval } = await buildApprovalConfig({ lane: "gtm" });
    expect(approval).toEqual({
      ai_answer_check: expect.any(Function),
      business_question: "not-applicable",
      expert_guidance: "not-applicable",
      inbox_threads: "not-applicable",
      problem_findings: "not-applicable",
      save_workspace_profile: "not-applicable",
      retrieve_workspace_knowledge: "not-applicable",
    });
  });

  it("returns the same user-approval on revalidation without replanning", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const { approval } = await buildApprovalConfig();
    const seoApproval = approval.seo_research;
    if (!seoApproval) throw new Error("missing approval function");
    const options = {
      toolCallId: "call-same",
      toolContext: CONTEXT_A,
    };
    const first = await seoApproval(
      { question: "keyword gap for example.com" },
      options,
    );
    planSeoResearchMock.mockClear();
    const second = await seoApproval(
      { question: "keyword gap for example.com" },
      options,
    );
    expect(second).toEqual(first);
    expect(planSeoResearchMock).not.toHaveBeenCalled();
  });

  it("denies a replayed approval response with no matching pending row without planning or creating", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const { approval } = await buildApprovalConfig();
    const seoApproval = approval.seo_research;
    if (!seoApproval) throw new Error("missing approval function");
    const createSpy = vi.spyOn(memoryApprovalStore, "create");

    const result = await seoApproval(
      { question: "keyword gap for example.com" },
      {
        toolCallId: "call-replayed",
        toolContext: CONTEXT_A,
        messages: approvalReplayMessages("call-replayed", "approval-other-ws"),
      },
    );

    expect(result).toMatchObject({ type: "denied" });
    expect((result as { reason: string }).reason).toMatch(/approval/i);
    expect(planSeoResearchMock).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
    expect(
      await memoryApprovalStore.findByToolCall(WS_A, "call-replayed"),
    ).toBeNull();
  });

  it("reuses a matching pending row on a replay without replanning", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const { approval } = await buildApprovalConfig();
    const seoApproval = approval.seo_research;
    if (!seoApproval) throw new Error("missing approval function");
    await seoApproval(
      { question: "keyword gap for example.com" },
      { toolCallId: "call-same", toolContext: CONTEXT_A, messages: [] },
    );
    planSeoResearchMock.mockClear();

    const replay = await seoApproval(
      { question: "keyword gap for example.com" },
      {
        toolCallId: "call-same",
        toolContext: CONTEXT_A,
        messages: approvalReplayMessages("call-same", "approval-same"),
      },
    );

    expect(replay).toMatchObject({ type: "user-approval" });
    expect(planSeoResearchMock).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).toMatchObject({
      toolCallId: "call-same",
    });
  });

  it("denies a second request while one approval is already pending", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const { approval } = await buildApprovalConfig();
    const seoApproval = approval.seo_research;
    if (!seoApproval) throw new Error("missing approval function");
    await seoApproval(
      { question: "keyword gap for example.com" },
      { toolCallId: "call-1", toolContext: CONTEXT_A },
    );

    const second = await seoApproval(
      { question: "backlink profile" },
      { toolCallId: "call-2", toolContext: CONTEXT_A },
    );
    expect(second).toMatchObject({ type: "denied" });
    expect((second as { reason: string }).reason.toLowerCase()).toContain(
      "already",
    );
    expect(await memoryApprovalStore.findPending(WS_A)).toMatchObject({
      toolCallId: "call-1",
    });
  });

  it("allows a new approval after the previous row was denied", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockResolvedValue(plan);
    const { approval } = await buildApprovalConfig({ messageId: "msg-new" });
    const seoApproval = approval.seo_research;
    if (!seoApproval) throw new Error("missing approval function");
    await seoApproval(
      { question: "keyword gap for example.com" },
      { toolCallId: "call-first", toolContext: CONTEXT_A },
    );
    const firstPending = await memoryApprovalStore.findPending(WS_A);
    if (!firstPending) throw new Error("missing pending row");
    await memoryApprovalStore.decide(WS_A, firstPending.id, "deny");

    const next = await seoApproval(
      { question: "keyword gap for example.com" },
      { toolCallId: "call-second", toolContext: CONTEXT_A },
    );
    expect(next).toMatchObject({ type: "user-approval" });
    expect(await memoryApprovalStore.findPending(WS_A)).toMatchObject({
      toolCallId: "call-second",
    });
  });

  it("denies with safe text when site or market is missing or planning fails", async () => {
    const { approval } = await buildApprovalConfig();
    const seoApproval = approval.seo_research;
    if (!seoApproval) throw new Error("missing approval function");
    const missing = await seoApproval(
      { question: "keyword gap" },
      { toolCallId: "call-missing", toolContext: CONTEXT_A },
    );
    expect(missing).toMatchObject({ type: "denied" });
    expect((missing as { reason: string }).reason).toMatch(/site/i);
    expect((missing as { reason: string }).reason).toMatch(/market/i);

    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    planSeoResearchMock.mockRejectedValueOnce(
      new Error("raw provider body with secret token"),
    );
    const failed = await seoApproval(
      { question: "keyword gap" },
      { toolCallId: "call-failed", toolContext: CONTEXT_A },
    );
    expect(failed).toEqual({
      type: "denied",
      reason: "Could not plan SEO research.",
    });
    expect(JSON.stringify(failed)).not.toContain("secret");
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("uses the tool context workspace, not another workspace's pending row", async () => {
    await memoryProfileStore.merge(WS_B, {
      website: "https://other.example",
      market: "uk",
    });
    const { approval } = await buildApprovalConfig();
    const seoApproval = approval.seo_research;
    if (!seoApproval) throw new Error("missing approval function");
    await memoryApprovalStore.create(WS_A, {
      messageId: "msg-a",
      toolCallId: "call-a",
      input: {
        request: {
          question: "q",
          site: "https://example.com",
          market: "us",
        },
        plan,
      },
      estimateUsd: 0.05,
    });
    planSeoResearchMock.mockResolvedValue(plan);

    const result = await seoApproval(
      { question: "keyword gap for other.example" },
      { toolCallId: "call-b", toolContext: CONTEXT_B },
    );

    expect(result).toMatchObject({ type: "user-approval" });
    expect(planSeoResearchMock).toHaveBeenCalledWith(
      {
        question: "keyword gap for other.example",
        site: "https://other.example",
        market: "uk",
      },
      undefined,
    );
  });
});

describe("seo_research tool execute", () => {
  it("executes the plan for the context workspace only after approval", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    const pending = await memoryApprovalStore.create(WS_A, {
      messageId: "msg-1",
      toolCallId: "call-approved",
      input: {
        request: {
          question: "keyword gap for example.com",
          site: "https://example.com",
          market: "us",
        },
        plan,
      },
      estimateUsd: 0.05,
    });
    const assertBudget = vi.fn(async () => {});
    const runCapability = vi.fn(async () => ({
      observations: [
        {
          summary: "keyword gap summary",
          sourceUrl: "https://example.com/result",
          observedAt: "2026-12-17T12:00:00.000Z",
          capability: "keyword_gap" as const,
          costUsd: 0.05,
        },
      ],
      costUsd: 0.05,
    }));
    const persistObservations = vi.fn(async () => {});
    const recordUsage = vi.fn(async () => {});
    const tools = await createChatTools({
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      seoDeps: {
        assertBudget,
        runCapability,
        persistObservations,
        recordUsage,
      },
    });

    const result = await runTool(
      tools,
      "seo_research",
      { question: "ignored duplicate model input" },
      { toolCallId: "call-approved", messages: [], context: CONTEXT_A },
    );

    expect(result).toMatchObject({
      status: "approved",
      message: expect.stringContaining("Executed 1"),
    });
    expect(assertBudget).toHaveBeenCalledWith(WS_A, 0.05);
    expect(runCapability).toHaveBeenCalledWith({
      capability: "keyword_gap",
      site: "https://example.com",
      market: "us",
      question: "keyword gap for example.com",
    });
    expect(persistObservations).toHaveBeenCalledTimes(1);
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(
      (await memoryApprovalStore.findByToolCall(WS_A, "call-approved"))?.status,
    ).toBe("executed");

    const duplicate = await runTool(
      tools,
      "seo_research",
      { question: "ignored duplicate model input" },
      { toolCallId: "call-approved", messages: [], context: CONTEXT_A },
    );
    expect(duplicate).toMatchObject({ status: "rejected" });
    expect(runCapability).toHaveBeenCalledTimes(1);
  });

  it("rejects without approval and never runs a provider capability", async () => {
    const runCapability = vi.fn();
    const tools = await createChatTools({
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      seoDeps: { runCapability },
    });

    const result = await runTool(
      tools,
      "seo_research",
      { question: "keyword gap for example.com" },
      { toolCallId: "call-pending", messages: [], context: CONTEXT_A },
    );

    expect(result).toMatchObject({ status: "rejected" });
    expect(runCapability).not.toHaveBeenCalled();
    expect(planSeoResearchMock).not.toHaveBeenCalled();
  });

  it("does not execute another workspace's pending row or without context", async () => {
    await memoryProfileStore.merge(WS_A, {
      website: "https://example.com",
      market: "us",
    });
    await memoryApprovalStore.create(WS_A, {
      messageId: "msg-1",
      toolCallId: "call-1",
      input: {
        request: {
          question: "keyword gap",
          site: "https://example.com",
          market: "us",
        },
        plan,
      },
      estimateUsd: 0.05,
    });
    const runCapability = vi.fn();
    const tools = await createChatTools({
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      seoDeps: { runCapability },
    });

    const wrongWorkspace = await runTool(
      tools,
      "seo_research",
      { question: "keyword gap" },
      { toolCallId: "call-1", messages: [], context: CONTEXT_B },
    );
    const missingContext = await runTool(
      tools,
      "seo_research",
      { question: "keyword gap" },
      { toolCallId: "call-1", messages: [] },
    );

    expect(wrongWorkspace).toMatchObject({ status: "rejected" });
    expect(missingContext).toMatchObject({ status: "rejected" });
    expect(runCapability).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WS_A)).not.toBeNull();
  });
});

describe("tool registration by lane", () => {
  it("registers only profile and retrieval tools on non-SEO lanes", async () => {
    for (const lane of ["gtm", "geo", "content"] as const) {
      const tools = await createChatTools({
        lane,
        profileStore: memoryProfileStore,
        approvalStore: memoryApprovalStore,
        retrieve: vi.fn(async () => retrievalOk),
      });
      expect(Object.keys(tools).sort()).toEqual([
        "ai_answer_check",
        "business_question",
        "expert_guidance",
        "inbox_threads",
        "problem_findings",
        "retrieve_workspace_knowledge",
        "save_workspace_profile",
      ]);
      expect("seo_research" in tools).toBe(false);
    }
  });

  it("registers seo_research on the SEO lane", async () => {
    const tools = await createChatTools({
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      retrieve: vi.fn(async () => retrievalOk),
    });
    expect(Object.keys(tools).sort()).toEqual([
      "ai_answer_check",
      "business_question",
      "expert_guidance",
      "inbox_threads",
      "problem_findings",
      "retrieve_workspace_knowledge",
      "save_workspace_profile",
      "seo_research",
    ]);
  });
});

describe("expert_guidance", () => {
  it("keeps every side of a disagreement", async () => {
    const sides = Array.from({ length: 6 }, (_, i) => `site${i}.com says ${"word ".repeat(40)}`);
    const tools = await createChatTools({
      lane: "geo", profileStore: memoryProfileStore,
      guidance: async () => [{
        topic: "t", question: "q", area: "geo", status: "contested", stance: "depends", guidance: `Sources disagree. ${sides.join(" ")}`, reviewBy: "2027-01-20",
        sources: sides.map((_, i) => ({ url: `https://site${i}.com/`, title: "t", domain: `site${i}.com`, tier: 3 as const, publishedAt: null, quote: "q" })),
      }],
    });
    const result = JSON.stringify(await runTool(tools, "expert_guidance", { topics: [] }));
    for (let i = 0; i < 6; i += 1) {
      expect(result).toContain(`site${i}.com says`);
      expect(result).toContain(`https://site${i}.com/`);
    }
  });
});
