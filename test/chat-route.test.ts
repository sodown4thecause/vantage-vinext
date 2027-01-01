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

function userMessage(id: string, text: string): UIMessage {
  return {
    id,
    role: "user",
    parts: [{ type: "text", text }],
  };
}

function humanApprovalRequestedMessage(id: string): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "tool-seo_research",
        toolCallId: "tool-call-1",
        state: "approval-requested",
        input: { question: seoRequest.question },
        approval: {
          id: "approval-1",
          requestReason: "SEO research serp_snapshot; estimated $0.05.",
          signature: "sig-1",
        },
      },
    ],
  } as UIMessage;
}

function approvalResponseMessage(
  id: string,
  approved: boolean,
  toolCallId = "tool-call-1",
): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "tool-seo_research",
        toolCallId,
        state: "approval-responded",
        input: { question: seoRequest.question },
        approval: {
          id: "approval-1",
          approved,
          requestReason: "SEO research serp_snapshot; estimated $0.05.",
        },
      },
    ],
  } as UIMessage;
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
    toolsContext: Record<string, { workspaceId: string; userId: string }>;
    toolApproval?: Record<string, unknown>;
  }> = [];
  const stream = vi.fn(
    async (args: {
      workspaceId: string;
      lane: string;
      system: string;
      messages: UIMessage[];
      tools: Record<string, unknown>;
      toolsContext: Record<string, { workspaceId: string; userId: string }>;
      toolApproval?: Record<string, unknown>;
    }) => {
      calls.push(args);
      return response;
    },
  );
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
        messages: [userMessage("too-large", "x".repeat(20000))],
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
  it("streams a normal chat with profile, tools, session tool contexts, persisted user message, and returns the stream response", async () => {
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
    for (const name of Object.keys(args.tools)) {
      expect(args.toolsContext[name], name).toEqual({
        workspaceId: DEV_WORKSPACE_ID,
        userId: "dev-user",
      });
    }
    expect(typeof args.toolApproval?.seo_research).toBe("function");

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

  it("omits seo_research from non-SEO lane tools and approval rules", async () => {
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
    expect(calls[0].toolApproval?.seo_research).toBeUndefined();
    expect(calls[0].toolApproval?.save_workspace_profile).toBe(
      "not-applicable",
    );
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

  it("marks a denied approval response denied with no provider calls and clears the pending row", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await createPendingApproval();
    const { calls, stream } = createStreamSpy();
    const assertBudget = vi.fn(async () => {});
    const runCapability = vi.fn();
    const persistObservations = vi.fn(async () => {});
    const recordUsage = vi.fn(async () => {});

    await handleChatRequest(
      post(
        validBody({
          lane: "seo",
          messages: [
            userMessage("msg-user-1", "Find a keyword gap"),
            approvalResponseMessage("msg-assistant-1", false),
          ],
        }),
      ),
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

    expect(stream).toHaveBeenCalledTimes(1);
    expect(calls[0].system).not.toContain("Approval pending");
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
    expect(persistObservations).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).toBeNull();
    expect(
      (await memoryApprovalStore.findByToolCall(DEV_WORKSPACE_ID, "tool-call-1"))
        ?.status,
    ).toBe("denied");
  });

  it("clears a pending approval denied after an intervening normal chat", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await createPendingApproval();
    const { calls, stream } = createStreamSpy();
    const assertBudget = vi.fn(async () => {});
    const runCapability = vi.fn();

    await handleChatRequest(
      post(
        validBody({
          lane: "seo",
          messages: [
            userMessage("msg-user-1", "Find a keyword gap"),
            humanApprovalRequestedMessage("msg-assistant-old"),
            userMessage("msg-user-2", "Actually, what is SEO?"),
            {
              id: "msg-assistant-new",
              role: "assistant",
              parts: [{ type: "text", text: "SEO is search optimization." }],
            } as UIMessage,
            approvalResponseMessage("msg-assistant-old", false),
          ],
        }),
      ),
      {
        profileStore: memoryProfileStore,
        messageStore: memoryMessageStore,
        approvalStore: memoryApprovalStore,
        approvalDeps: { assertBudget, runCapability },
        stream,
      },
    );

    expect(stream).toHaveBeenCalledTimes(1);
    expect(calls[0].system).not.toContain("Approval pending");
    expect(assertBudget).not.toHaveBeenCalled();
    expect(runCapability).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).toBeNull();
    expect(
      (await memoryApprovalStore.findByToolCall(DEV_WORKSPACE_ID, "tool-call-1"))
        ?.status,
    ).toBe("denied");
  });

  it("passes an approved response to the stream without pre-spending", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await memoryMessageStore.append(DEV_WORKSPACE_ID, [
      {
        id: "msg-user-1",
        lane: "seo",
        role: "user",
        parts: [{ type: "text", text: "Find a keyword gap" }],
        createdAt: "2026-12-17T00:00:01.000Z",
      },
    ]);
    await createPendingApproval();
    const { calls, stream } = createStreamSpy();
    const runCapability = vi.fn();

    await handleChatRequest(
      post(
        validBody({
          lane: "seo",
          messages: [
            userMessage("msg-user-1", "Find a keyword gap"),
            approvalResponseMessage("msg-assistant-1", true),
          ],
        }),
      ),
      {
        profileStore: memoryProfileStore,
        messageStore: memoryMessageStore,
        approvalStore: memoryApprovalStore,
        approvalDeps: { runCapability },
        stream,
      },
    );

    expect(stream).toHaveBeenCalledTimes(1);
    expect(runCapability).not.toHaveBeenCalled();
    expect(calls[0].system).not.toContain("Approval pending");
    // The approval row stays pending until the signed stream executes it.
    expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).not.toBeNull();
    // The already-stored user message is not appended a second time.
    const rows = await memoryMessageStore.list(DEV_WORKSPACE_ID);
    expect(rows.filter((row) => row.id === "msg-user-1")).toHaveLength(1);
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

  it("does not parse approve text when a pending approval exists without an approval response part", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await createPendingApproval();
    const { calls, stream } = createStreamSpy();
    const runCapability = vi.fn();

    await handleChatRequest(
      post(
        validBody({
          lane: "seo",
          messages: [userMessage("msg-user-2", "approve")],
        }),
      ),
      {
        profileStore: memoryProfileStore,
        messageStore: memoryMessageStore,
        approvalStore: memoryApprovalStore,
        approvalDeps: { runCapability },
        stream,
      },
    );

    expect(stream).toHaveBeenCalledTimes(1);
    expect(calls[0].system).not.toContain("Approval pending");
    expect(runCapability).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).toBeNull();
  });

  it("supersedes a pending approval when the user sends normal chat", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    await createPendingApproval();
    const { calls, stream } = createStreamSpy();
    const runCapability = vi.fn();

    await handleChatRequest(
      post(
        validBody({
          lane: "seo",
          messages: [userMessage("msg-user-2", "what else?")],
        }),
      ),
      {
        profileStore: memoryProfileStore,
        messageStore: memoryMessageStore,
        approvalStore: memoryApprovalStore,
        approvalDeps: { runCapability },
        stream,
      },
    );

    expect(stream).toHaveBeenCalledTimes(1);
    expect(calls[0].system).not.toContain("Approval pending");
    expect(runCapability).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).toBeNull();
    expect(
      (await memoryApprovalStore.findByToolCall(DEV_WORKSPACE_ID, "tool-call-1"))
        ?.status,
    ).toBe("denied");
  });
});

describe("off-limits list", () => {
  it("reaches the model on every turn", async () => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    const { calls, stream } = createStreamSpy();
    await handleChatRequest(post(validBody()), {
      stream,
      getOnboarding: async () => ({ answers: { offLimits: "Revenue figures" } }) as never,
    });
    expect(calls[0].system).toContain("Revenue figures");
  });

  it("stops the chat when the list cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { handleChatRequest } = await import("@/lib/chat/service");
    const { calls, stream } = createStreamSpy();
    const response = await handleChatRequest(post(validBody()), { stream, getOnboarding: async () => { throw new Error("down"); } }).catch(() => null);
    expect(response?.ok ?? false).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
