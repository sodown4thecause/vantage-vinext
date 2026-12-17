import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

import {
  memoryApprovalStore,
  resetMemoryApprovalStore,
} from "@/lib/chat/approval-store";
import {
  memoryMessageStore,
  resetMemoryMessageStore,
} from "@/lib/chat/message-store";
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

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

const seoRequest: SeoResearchRequest = {
  question: "keyword gap for tracker.example",
  site: "https://tracker.example",
  market: "us",
};

const seoPlan: SeoResearchPlan = {
  capabilities: ["serp_snapshot"],
  estimateUsd: 0.05,
  tier: 1,
  reason: "template match",
};

function observation(): DataForSeoObservation {
  return {
    summary: "SERP snapshot summary for tracker.example",
    sourceUrl: "https://tracker.example/result",
    observedAt: "2026-12-17T12:00:00.000Z",
    capability: "serp_snapshot",
    costUsd: 0.05,
  };
}

function userMessage(id: string, text: string): UIMessage {
  return {
    id,
    role: "user",
    parts: [{ type: "text", text }],
  };
}

function post(body: unknown) {
  return new Request("https://vantage.test/api/workspace/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: DEV_WORKSPACE_ID,
    lane: "gtm",
    messages: [userMessage("msg-user-1", "Hello")],
    ...overrides,
  };
}

function createStreamSpy() {
  const response = new Response("stream-body", {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
  const calls: Array<{
    workspaceId: string;
    lane: string;
    system: string;
    messages: UIMessage[];
    tools: Record<string, unknown>;
  }> = [];
  const stream = vi.fn(async (args: {
    workspaceId: string;
    lane: string;
    system: string;
    messages: UIMessage[];
    tools: Record<string, unknown>;
  }) => {
    calls.push(args);
    return response;
  });
  return { response, calls, stream };
}

async function createPendingApproval() {
  return memoryApprovalStore.create(DEV_WORKSPACE_ID, {
    messageId: "msg-user-1",
    toolCallId: "tool-call-1",
    input: { request: seoRequest, plan: seoPlan },
    estimateUsd: seoPlan.estimateUsd,
  });
}

async function loadRoute() {
  return await import("@/app/api/workspace/chat/route");
}

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  resetMemoryProfileStore();
  resetMemoryMessageStore();
  resetMemoryApprovalStore();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/workspace/chat validation and auth", () => {
  it("400s invalid bodies", async () => {
    const { POST } = await loadRoute();
    const invalid = [
      {},
      { workspaceId: DEV_WORKSPACE_ID, lane: "gtm" },
      { workspaceId: "not-a-uuid", lane: "gtm", messages: [] },
      validBody({ lane: "vibes" }),
      validBody({ messages: "not-an-array" }),
      validBody({ messages: [{ id: "m1", role: "user" }] }),
      validBody({ messages: [{ id: "m1", role: "user", parts: "nope" }] }),
      validBody({ messages: [{ id: "m1", role: "tool", parts: [] }] }),
      validBody({ messages: [{ id: "m1", role: "system", parts: [] }] }),
      validBody({
        messages: Array.from({ length: 51 }, (_, index) =>
          userMessage(`too-many-${index}`, "hello"),
        ),
      }),
      validBody({
        messages: [
          userMessage("too-large", "x".repeat(20000)),
        ],
      }),
    ];
    for (const body of invalid) {
      const res = await POST(post(body));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("403s another workspace id", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post(validBody({ workspaceId: OTHER_WORKSPACE_ID })));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });
});

describe("handleChatRequest", () => {
  it("streams a normal chat with profile, tools, persisted user message, and returns the stream response", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await memoryProfileStore.merge(DEV_WORKSPACE_ID, {
      product: "Tracker",
      audience: "Ops leads",
      competitors: ["Acme"],
      website: "https://tracker.example",
    });
    const { response, calls, stream } = createStreamSpy();
    const body = validBody({
      lane: "seo",
      messages: [userMessage("msg-user-1", "What should we do next?")],
    });
    const seenDuringStream: string[] = [];

    const res = await handleChatRequest(post(body), {
      profileStore: memoryProfileStore,
      messageStore: memoryMessageStore,
      approvalStore: memoryApprovalStore,
      stream: async (args) => {
        const rows = await memoryMessageStore.list(DEV_WORKSPACE_ID);
        seenDuringStream.push(...rows.map((row) => row.id));
        return stream(args as never);
      },
    });

    expect(res).toBe(response);
    expect(stream).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    const args = calls[0];
    expect(args.workspaceId).toBe(DEV_WORKSPACE_ID);
    expect(args.lane).toBe("seo");
    expect(args.system).toContain("Tracker");
    expect(args.system).toContain("Ops leads");
    expect(args.system).toContain("seo_research");
    expect(args.messages).toEqual(body.messages);
    expect(Object.keys(args.tools)).toEqual(
      expect.arrayContaining([
        "save_workspace_profile",
        "retrieve_workspace_knowledge",
        "seo_research",
      ]),
    );

    expect(seenDuringStream).toContain("msg-user-1");
    const rows = await memoryMessageStore.list(DEV_WORKSPACE_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "msg-user-1",
      workspaceId: DEV_WORKSPACE_ID,
      lane: "seo",
      role: "user",
      parts: [{ type: "text", text: "What should we do next?" }],
    });
  });

  it("loads stored history and merges it with posted messages by id for model context", async () => {
    await memoryMessageStore.append(DEV_WORKSPACE_ID, [
      {
        id: "stored-user-1",
        lane: "gtm",
        role: "user",
        parts: [{ type: "text", text: "Old question" }],
        createdAt: "2026-12-17T00:00:01.000Z",
      },
      {
        id: "stored-assistant-1",
        lane: "gtm",
        role: "assistant",
        parts: [{ type: "text", text: "Old answer" }],
        createdAt: "2026-12-17T00:00:02.000Z",
      },
    ]);
    const { handleChatRequest } = await import("@/lib/chat/service");
    const { calls, stream } = createStreamSpy();

    await handleChatRequest(
      post(
        validBody({
          messages: [
            userMessage("stored-user-1", "Old question"),
            userMessage("msg-user-1", "New question"),
          ],
        }),
      ),
      {
        profileStore: memoryProfileStore,
        messageStore: memoryMessageStore,
        approvalStore: memoryApprovalStore,
        stream,
      },
    );

    expect(calls[0].messages.map((message) => message.id)).toEqual([
      "stored-user-1",
      "stored-assistant-1",
      "msg-user-1",
    ]);
    const rows = await memoryMessageStore.list(DEV_WORKSPACE_ID);
    expect(rows.map((row) => row.id)).toEqual([
      "stored-user-1",
      "stored-assistant-1",
      "msg-user-1",
    ]);
  });

  it("omits seo_research from non-SEO lane tools", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    const { calls, stream } = createStreamSpy();
    await handleChatRequest(post(validBody({ lane: "gtm" })), {
      profileStore: memoryProfileStore,
      messageStore: memoryMessageStore,
      approvalStore: memoryApprovalStore,
      stream,
    });

    expect(stream).toHaveBeenCalledTimes(1);
    expect(Object.keys(calls[0].tools)).toEqual(
      expect.arrayContaining(["save_workspace_profile", "retrieve_workspace_knowledge"]),
    );
    expect(Object.keys(calls[0].tools)).not.toContain("seo_research");
  });

  it("triggers onboarding instruction when the profile is missing", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    const { calls, stream } = createStreamSpy();
    await handleChatRequest(post(validBody()), {
      profileStore: memoryProfileStore,
      messageStore: memoryMessageStore,
      approvalStore: memoryApprovalStore,
      stream,
    });

    expect(stream).toHaveBeenCalledTimes(1);
    expect(calls[0].system.toLowerCase()).toContain("onboard");
  });

  it("denies a pending approval without calling stream or runCapability", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await createPendingApproval();
    const { stream } = createStreamSpy();
    const assertBudget = vi.fn(async () => {});
    const runCapability = vi.fn();
    const persistObservations = vi.fn(async () => {});
    const recordUsage = vi.fn(async () => {});

    const res = await handleChatRequest(
      post(validBody({ lane: "seo", messages: [userMessage("msg-user-2", "deny")] })),
      {
        profileStore: memoryProfileStore,
        messageStore: memoryMessageStore,
        approvalStore: memoryApprovalStore,
        approvalDeps: {
          assertBudget,
          runCapability,
          persistObservations,
          recordUsage,
        },
        stream,
      },
    );

    expect(stream).not.toHaveBeenCalled();
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
    expect(persistObservations).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
    const text = await res.text();
    expect(text.toLowerCase()).toContain("denied");
    const rows = await memoryMessageStore.list(DEV_WORKSPACE_ID);
    expect(rows.map((row) => row.id)).toContain("msg-user-2");
    const assistant = rows.find((row) => row.role === "assistant");
    expect(assistant).toBeDefined();
    expect(text).toContain(assistant?.id ?? "missing-assistant-id");
    expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).toBeNull();
  });

  it("persists the approve reply before spending and keeps a single user row", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await createPendingApproval();
    const { stream } = createStreamSpy();
    let persistedBeforeRun = false;
    const runCapability = vi.fn(
      async (): Promise<DataForSeoCapabilityResult> => {
        const rows = await memoryMessageStore.list(DEV_WORKSPACE_ID);
        persistedBeforeRun = rows.some((row) => row.id === "msg-user-2");
        return { observations: [observation()], costUsd: 0.05 };
      },
    );

    await handleChatRequest(
      post(validBody({ lane: "seo", messages: [userMessage("msg-user-2", "approve")] })),
      {
        profileStore: memoryProfileStore,
        messageStore: memoryMessageStore,
        approvalStore: memoryApprovalStore,
        approvalDeps: {
          assertBudget: vi.fn(async () => {}),
          runCapability,
          persistObservations: vi.fn(async () => {}),
          recordUsage: vi.fn(async () => {}),
        },
        stream,
      },
    );

    expect(persistedBeforeRun).toBe(true);
    const rows = await memoryMessageStore.list(DEV_WORKSPACE_ID);
    expect(rows.filter((row) => row.id === "msg-user-2")).toHaveLength(1);
  });

  it("executes an approved pending plan once and streams with observation context", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await createPendingApproval();
    const { calls, response, stream } = createStreamSpy();
    const assertBudget = vi.fn(async () => {});
    const runCapability = vi.fn(
      async (
        input: DataForSeoCapabilityInput,
      ): Promise<DataForSeoCapabilityResult> => ({
        observations: [observation()],
        costUsd: 0.05,
      }),
    );
    const persistObservations = vi.fn(async () => {});
    const recordUsage = vi.fn(async () => {});
    const deps = {
      profileStore: memoryProfileStore,
      messageStore: memoryMessageStore,
      approvalStore: memoryApprovalStore,
      approvalDeps: {
        assertBudget,
        runCapability,
        persistObservations,
        recordUsage,
      },
      stream,
    };

    const res = await handleChatRequest(
      post(validBody({ lane: "seo", messages: [userMessage("msg-user-2", "approve")] })),
      deps,
    );

    expect(res).toBe(response);
    expect(assertBudget).toHaveBeenCalledTimes(1);
    expect(runCapability).toHaveBeenCalledTimes(1);
    expect(persistObservations).toHaveBeenCalledTimes(1);
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(stream).toHaveBeenCalledTimes(1);
    expect(calls[0].system).toContain("SERP snapshot summary for tracker.example");
    expect(calls[0].system).toContain("Approved");

    // A second approve reply must not re-execute because no pending row remains.
    await handleChatRequest(
      post(validBody({ lane: "seo", messages: [userMessage("msg-user-3", "approve")] })),
      deps,
    );
    expect(runCapability).toHaveBeenCalledTimes(1);
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it("treats approve text with no pending approval as normal chat", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    const { stream } = createStreamSpy();
    const assertBudget = vi.fn(async () => {});
    const runCapability = vi.fn();

    await handleChatRequest(
      post(validBody({ messages: [userMessage("msg-user-2", "approve")] })),
      {
        profileStore: memoryProfileStore,
        messageStore: memoryMessageStore,
        approvalStore: memoryApprovalStore,
        approvalDeps: { assertBudget, runCapability },
        stream,
      },
    );

    expect(stream).toHaveBeenCalledTimes(1);
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
  });

  it("proceeds as normal chat when a pending approval exists but the user sends other text", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await createPendingApproval();
    const { calls, stream } = createStreamSpy();
    const runCapability = vi.fn();

    await handleChatRequest(
      post(validBody({ lane: "seo", messages: [userMessage("msg-user-2", "what else?")] })),
      {
        profileStore: memoryProfileStore,
        messageStore: memoryMessageStore,
        approvalStore: memoryApprovalStore,
        approvalDeps: { runCapability },
        stream,
      },
    );

    expect(stream).toHaveBeenCalledTimes(1);
    expect(calls[0].system).toContain("approve");
    expect(calls[0].system).toContain("deny");
    expect(runCapability).not.toHaveBeenCalled();
  });
});
