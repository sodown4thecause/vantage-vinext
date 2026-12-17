import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";

const mocks = vi.hoisted(() => ({
  planSeoResearch: vi.fn(),
  currentModel: null as unknown,
}));

vi.mock("@/lib/ai/neon-gateway", () => ({
  neonChatModel: () => mocks.currentModel,
}));

vi.mock("@/lib/dataforseo/router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/dataforseo/router")>();
  return {
    ...actual,
    planSeoResearch: (...args: Parameters<typeof actual.planSeoResearch>) =>
      mocks.planSeoResearch(...args),
  };
});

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
import {
  findPendingApprovalRequest,
  hasOutstandingApprovalResponse,
  storedMessagesToUIMessages,
} from "@/lib/chat/messages";
import type { SeoResearchPlan } from "@/lib/dataforseo/types";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

const plan: SeoResearchPlan = {
  capabilities: ["keyword_gap"],
  estimateUsd: 0.05,
  tier: 1,
  reason: "template match",
};

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

function streamOf(parts: unknown[]) {
  return {
    stream: new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    }),
  };
}

function toolCallStream() {
  return streamOf([
    { type: "stream-start", warnings: [] },
    {
      type: "tool-call",
      toolCallId: "call-1",
      toolName: "seo_research",
      input: JSON.stringify({ question: "keyword gap for tracker.example" }),
    },
    {
      type: "finish",
      finishReason: { unified: "tool-calls", raw: "tool_calls" },
      usage,
    },
  ]);
}

function textStream(text = "Done.") {
  return streamOf([
    { type: "stream-start", warnings: [] },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: text },
    { type: "text-end", id: "t1" },
    { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
  ]);
}

function installModel(...streams: Array<ReturnType<typeof streamOf>>) {
  const queue = [...streams];
  const model = new MockLanguageModelV4({
    doStream: vi.fn(async () => {
      return queue.shift() ?? textStream();
    }),
  });
  mocks.currentModel = model;
  return model;
}

function post(body: unknown) {
  return new Request("https://vantage.test/api/workspace/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function createExecutionDeps() {
  const assertBudget = vi.fn(async () => {});
  const runCapability = vi.fn(async () => ({
    observations: [
      {
        summary: "keyword gap summary",
        sourceUrl: "https://tracker.example/result",
        observedAt: "2026-12-17T12:00:00.000Z",
        capability: "keyword_gap" as const,
        costUsd: 0.05,
      },
    ],
    costUsd: 0.05,
  }));
  const persistObservations = vi.fn(async () => {});
  const recordUsage = vi.fn(async () => {});
  return {
    assertBudget,
    runCapability,
    persistObservations,
    recordUsage,
    approvalDeps: {
      assertBudget,
      runCapability,
      persistObservations,
      recordUsage,
    },
  };
}

function baseDeps(approvalDeps: ReturnType<typeof createExecutionDeps>["approvalDeps"]) {
  return {
    profileStore: memoryProfileStore,
    messageStore: memoryMessageStore,
    approvalStore: memoryApprovalStore,
    approvalDeps,
  };
}

async function findStoredApprovalPart() {
  const rows = await memoryMessageStore.list(DEV_WORKSPACE_ID);
  for (const message of storedMessagesToUIMessages(rows)) {
    for (const part of message.parts as Array<Record<string, unknown>>) {
      if (
        typeof part.type === "string" &&
        part.type.startsWith("tool-seo_research") &&
        part.state === "approval-requested"
      ) {
        return { messages: storedMessagesToUIMessages(rows), part };
      }
    }
  }
  throw new Error("approval part not persisted");
}

function replayMessages(
  messages: UIMessage[],
  part: Record<string, unknown>,
  options: { approved?: boolean; signature?: string | null } = {},
): UIMessage[] {
  return messages.map((message) => ({
    ...message,
    parts: message.parts.map((candidate) => {
      if (candidate !== part) return candidate;
      const approval = { ...(part.approval as Record<string, unknown>) };
      if (options.approved !== undefined) approval.approved = options.approved;
      if (options.signature === null) delete approval.signature;
      else if (options.signature !== undefined) approval.signature = options.signature;
      return {
        ...part,
        state: "approval-responded",
        approval,
      };
    }),
  })) as UIMessage[];
}

function chatBody(messages: UIMessage[]) {
  return {
    workspaceId: DEV_WORKSPACE_ID,
    lane: "seo",
    messages,
  };
}

async function firstRequest() {
  const { handleChatRequest } = await import("@/lib/chat/service");
  const exec = createExecutionDeps();
  const res = await handleChatRequest(
    post(
      chatBody([
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "Find a keyword gap" }],
        },
      ]),
    ),
    baseDeps(exec.approvalDeps),
  );
  await res.text();
  const stored = await findStoredApprovalPart();
  return { exec, stored };
}

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  resetMemoryProfileStore();
  resetMemoryMessageStore();
  resetMemoryApprovalStore();
  mocks.planSeoResearch.mockReset();
  mocks.planSeoResearch.mockResolvedValue(plan);
  mocks.currentModel = null;
  return memoryProfileStore.merge(DEV_WORKSPACE_ID, {
    product: "Tracker",
    audience: "Ops leads",
    website: "https://tracker.example",
    market: "us",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("signed tool approval flow", () => {
  it("requests a signed user approval before any DataForSEO call, then executes once after a valid approval replay", async () => {
    installModel(toolCallStream());
    const { exec, stored } = await firstRequest();

    expect(exec.runCapability).not.toHaveBeenCalled();
    expect(exec.assertBudget).not.toHaveBeenCalled();
    expect(stored.part.approval).toMatchObject({
      requestReason: expect.stringContaining(
        "/v3/dataforseo_labs/google/domain_intersection/live",
      ),
      signature: expect.any(String),
    });
    expect(
      (stored.part.approval as { requestReason?: string }).requestReason,
    ).toContain("$0.05");
    const pending = await memoryApprovalStore.findPending(DEV_WORKSPACE_ID);
    expect(pending?.toolCallId).toBe("call-1");

    installModel(textStream("Approved answer."));
    const { handleChatRequest } = await import("@/lib/chat/service");
    const res = await handleChatRequest(
      post(
        chatBody(
          replayMessages(stored.messages, stored.part, { approved: true }),
        ),
      ),
      baseDeps(exec.approvalDeps),
    );
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Approved answer.");

    expect(exec.assertBudget).toHaveBeenCalledTimes(1);
    expect(exec.runCapability).toHaveBeenCalledTimes(1);
    expect(exec.persistObservations).toHaveBeenCalledTimes(1);
    expect(exec.recordUsage).toHaveBeenCalledTimes(1);
    expect(
      (await memoryApprovalStore.findByToolCall(DEV_WORKSPACE_ID, "call-1"))
        ?.status,
    ).toBe("executed");

    // Replaying the same approval cannot execute the tool twice.
    installModel(textStream("Duplicate ignored."));
    await handleChatRequest(
      post(
        chatBody(
          replayMessages(stored.messages, stored.part, { approved: true }),
        ),
      ),
      baseDeps(exec.approvalDeps),
    ).then((response) => response.text());
    expect(exec.runCapability).toHaveBeenCalledTimes(1);
  });

  it("does not execute or loop on an old approval response after intervening normal chat", async () => {
    for (const approved of [true, false]) {
      resetMemoryProfileStore();
      resetMemoryMessageStore();
      resetMemoryApprovalStore();
      await memoryProfileStore.merge(DEV_WORKSPACE_ID, {
        product: "Tracker",
        audience: "Ops leads",
        website: "https://tracker.example",
        market: "us",
      });
      installModel(toolCallStream());
      const { exec, stored } = await firstRequest();
      mocks.planSeoResearch.mockClear();
      const oldResponded = replayMessages(stored.messages, stored.part, {
        approved,
      });
      const messages = [
        ...oldResponded,
        {
          id: "user-2",
          role: "user",
          parts: [{ type: "text", text: "Actually, what is SEO?" }],
        } as UIMessage,
      ];
      expect(findPendingApprovalRequest(messages)).toBeNull();
      expect(hasOutstandingApprovalResponse(messages)).toBe(false);
      const model = installModel(textStream("SEO is search optimization."));
      const { handleChatRequest } = await import("@/lib/chat/service");
      const res = await handleChatRequest(
        post(chatBody(messages)),
        baseDeps(exec.approvalDeps),
      );
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain("SEO is search optimization.");
      expect(model.doStreamCalls).toHaveLength(1);
      expect(exec.assertBudget).not.toHaveBeenCalled();
      expect(exec.runCapability).not.toHaveBeenCalled();
      expect(exec.persistObservations).not.toHaveBeenCalled();
      expect(exec.recordUsage).not.toHaveBeenCalled();
      expect(mocks.planSeoResearch).not.toHaveBeenCalled();
      expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).toBeNull();
      expect(
        (await memoryApprovalStore.findByToolCall(DEV_WORKSPACE_ID, "call-1"))
          ?.status,
      ).toBe("denied");
    }
  });

  it("denies workspace B's signed approval replayed into workspace A without planning or provider calls", async () => {
    const WORKSPACE_A = "00000000-0000-4000-8000-000000000002";
    installModel(toolCallStream());
    const { stored } = await firstRequest();
    expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).not.toBeNull();
    await memoryProfileStore.merge(WORKSPACE_A, {
      product: "Other",
      audience: "Ops leads",
      website: "https://other.example",
      market: "us",
    });
    mocks.planSeoResearch.mockClear();
    const createSpy = vi.spyOn(memoryApprovalStore, "create");
    const execA = createExecutionDeps();
    const { createChatTools, createChatToolApproval } = await import(
      "@/lib/chat/tools"
    );
    const { defaultChatStream } = await import("@/lib/chat/service");
    const tools = await createChatTools({
      lane: "seo",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
      seoDeps: {
        ...execA.approvalDeps,
        approvalStore: memoryApprovalStore,
        profileStore: memoryProfileStore,
      },
    });
    const toolApproval = createChatToolApproval({
      tools,
      messageId: "msg-replay-a",
      profileStore: memoryProfileStore,
      approvalStore: memoryApprovalStore,
    });
    const toolsContext = Object.fromEntries(
      Object.keys(tools).map((name) => [
        name,
        { workspaceId: WORKSPACE_A, userId: "user-a" },
      ]),
    );
    const model = installModel(textStream("Replay denied safely."));
    const replay = replayMessages(stored.messages, stored.part, {
      approved: true,
    });
    const stream = defaultChatStream(memoryMessageStore, {
      model: () => model as never,
    });
    const response = await stream({
      workspaceId: WORKSPACE_A,
      lane: "seo",
      system: "SEO lane",
      messages: replay,
      tools,
      toolsContext,
      toolApproval,
    });

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("Replay denied safely.");
    expect(body).toContain("output-denied");
    expect(model.doStreamCalls).toHaveLength(1);
    const promptSentToModel = JSON.stringify(model.doStreamCalls[0]?.prompt);
    expect(promptSentToModel).toContain("execution-denied");
    expect(promptSentToModel).toContain(
      "No pending SEO research approval matches this request",
    );
    expect(execA.assertBudget).not.toHaveBeenCalled();
    expect(execA.runCapability).not.toHaveBeenCalled();
    expect(execA.persistObservations).not.toHaveBeenCalled();
    expect(execA.recordUsage).not.toHaveBeenCalled();
    expect(mocks.planSeoResearch).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    expect(await memoryApprovalStore.findPending(WORKSPACE_A)).toBeNull();
    expect(
      await memoryApprovalStore.findByToolCall(WORKSPACE_A, "call-1"),
    ).toBeNull();
    expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).not.toBeNull();
  });

  it("does not execute on a tampered or missing signature", async () => {
    for (const signature of ["tampered-signature", null] as const) {
      resetMemoryMessageStore();
      resetMemoryApprovalStore();
      installModel(toolCallStream());
      const { exec, stored } = await firstRequest();
      installModel(textStream());
      const { handleChatRequest } = await import("@/lib/chat/service");
      const res = await handleChatRequest(
        post(
          chatBody(
            replayMessages(stored.messages, stored.part, {
              approved: true,
              signature,
            }),
          ),
        ),
        baseDeps(exec.approvalDeps),
      );
      await res.text();
      expect(exec.runCapability).not.toHaveBeenCalled();
      expect(exec.assertBudget).not.toHaveBeenCalled();
      const row = await memoryApprovalStore.findByToolCall(
        DEV_WORKSPACE_ID,
        "call-1",
      );
      expect(row?.status).toBe("pending");
    }
  });

  it("does not execute when the approval response denies", async () => {
    installModel(toolCallStream());
    const { exec, stored } = await firstRequest();
    installModel(textStream("Denied answer."));
    const { handleChatRequest } = await import("@/lib/chat/service");
    const res = await handleChatRequest(
      post(
        chatBody(
          replayMessages(stored.messages, stored.part, { approved: false }),
        ),
      ),
      baseDeps(exec.approvalDeps),
    );
    await res.text();
    expect(exec.runCapability).not.toHaveBeenCalled();
    expect(exec.assertBudget).not.toHaveBeenCalled();
    expect(
      (await memoryApprovalStore.findByToolCall(DEV_WORKSPACE_ID, "call-1"))
        ?.status,
    ).toBe("denied");
    expect(await memoryApprovalStore.findPending(DEV_WORKSPACE_ID)).toBeNull();
  });
});
