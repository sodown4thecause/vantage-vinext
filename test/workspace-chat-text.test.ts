import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import {
  collectToolApprovalResponses,
  extractUIMessageText,
  findPendingApprovalRequest,
  hasOutstandingApprovalResponse,
  mergeChatMessages,
  parseApprovalCommand,
  planComposerSubmit,
  storedMessagesToUIMessages,
  stripSupersededApprovalParts,
  toolStatusLines,
} from "@/lib/chat/messages";

function message(parts: unknown[]): UIMessage {
  return { id: "msg-1", role: "assistant", parts } as UIMessage;
}

describe("extractUIMessageText", () => {
  it("joins multiple text parts in order", () => {
    expect(
      extractUIMessageText(
        message([
          { type: "text", text: "First " },
          { type: "text", text: "second." },
        ]),
      ),
    ).toBe("First second.");
  });

  it("ignores non-text parts", () => {
    const text = extractUIMessageText(
      message([
        { type: "step-start" },
        { type: "text", text: "Visible" },
        { type: "tool-seo_research", toolCallId: "call-1", state: "input-available" },
        { type: "reasoning", text: "hidden" },
        { type: "text", text: " answer" },
      ]),
    );
    expect(text).toBe("Visible answer");
  });

  it("returns an empty string for empty parts", () => {
    expect(extractUIMessageText(message([]))).toBe("");
  });

  it("returns an empty string when text is missing", () => {
    expect(extractUIMessageText(message([{ type: "text" }]))).toBe("");
    expect(
      extractUIMessageText({ id: "msg-2", role: "user" } as unknown as UIMessage),
    ).toBe("");
  });
});

describe("stored chat message helpers", () => {
  it("converts stored messages to UI messages and drops stored system roles", () => {
    const converted = storedMessagesToUIMessages([
      {
        id: "stored-1",
        workspaceId: "ws-1",
        lane: "gtm",
        role: "user",
        parts: [{ type: "text", text: "Hello" }],
        createdAt: "2026-12-17T00:00:01.000Z",
      },
      {
        id: "stored-2",
        workspaceId: "ws-1",
        lane: "gtm",
        role: "system",
        parts: [{ type: "text", text: "hidden" }],
        createdAt: "2026-12-17T00:00:02.000Z",
      },
    ]);

    expect(converted).toEqual([
      { id: "stored-1", role: "user", parts: [{ type: "text", text: "Hello" }] },
    ]);
  });

  it("merges stored history with posted messages, deduping by id and keeping latest", () => {
    const merged = mergeChatMessages(
      [
        {
          id: "m1",
          workspaceId: "ws-1",
          lane: "gtm",
          role: "user",
          parts: [{ type: "text", text: "stored" }],
          createdAt: "2026-12-17T00:00:01.000Z",
        },
      ],
      [
        {
          id: "m1",
          role: "user",
          parts: [{ type: "text", text: "posted" }],
        } as UIMessage,
        {
          id: "m2",
          role: "assistant",
          parts: [{ type: "text", text: "new" }],
        } as UIMessage,
      ],
    );

    expect(merged.map((entry) => entry.id)).toEqual(["m1", "m2"]);
    expect(extractUIMessageText(merged[0])).toBe("posted");
  });
});

describe("toolStatusLines", () => {
  it("renders plain-text statuses for dynamic and named tool parts", () => {
    const lines = toolStatusLines([
      {
        type: "dynamic-tool",
        toolName: "seo_research",
        state: "input-available",
        output: { status: "pending_approval" },
      },
      {
        type: "tool-retrieve_workspace_knowledge",
        state: "output-available",
        output: { refused: false },
      },
      { type: "text", text: "ignored" },
    ] as unknown as UIMessage["parts"]);

    expect(lines).toEqual([
      "Tool seo_research: pending approval",
      "Tool retrieve_workspace_knowledge: done",
    ]);
  });

  it("shows unknown state names verbatim and ignores malformed parts", () => {
    expect(
      toolStatusLines([
        null,
        { type: "tool-save_workspace_profile", state: "mystery" },
        { type: "dynamic-tool", toolName: "x", state: "output-error" },
      ] as unknown as UIMessage["parts"]),
    ).toEqual([
      "Tool save_workspace_profile: mystery",
      "Tool x: failed",
    ]);
  });
});


describe("approval composer helpers", () => {
  const approvalPart = {
    type: "tool-seo_research",
    toolCallId: "call-1",
    state: "approval-requested",
    input: { question: "keyword gap" },
    approval: {
      id: "approval-1",
      requestReason: "SEO research: keyword_gap; estimated $0.05.",
      signature: "sig-1",
    },
  };

  it("parses approve and deny commands case-insensitively", () => {
    expect(parseApprovalCommand("approve")).toBe("approve");
    expect(parseApprovalCommand("  DENY! ")).toBe("deny");
    expect(parseApprovalCommand("approved")).toBeNull();
    expect(parseApprovalCommand("please approve")).toBeNull();
  });

  it("finds a manual approval request on the latest assistant message", () => {
    const assistant = message([{ type: "text", text: "Approve?" }, approvalPart]);
    expect(
      findPendingApprovalRequest([message([]), assistant]),
    ).toEqual({
      id: "approval-1",
      toolCallId: "call-1",
      requestReason: "SEO research: keyword_gap; estimated $0.05.",
    });
  });

  it("ignores automatic approvals and approvals already answered", () => {
    expect(
      findPendingApprovalRequest([
        message([
          {
            ...approvalPart,
            approval: { ...approvalPart.approval, isAutomatic: true },
          },
        ]),
      ]),
    ).toBeNull();
    expect(
      findPendingApprovalRequest([
        message([
          {
            ...approvalPart,
            state: "approval-responded",
            approval: { ...approvalPart.approval, approved: true },
          },
        ]),
      ]),
    ).toBeNull();
  });

  it("turns approve/deny into an approval response only when one is pending", () => {
    const assistant = message([approvalPart]);
    expect(planComposerSubmit("approve", [assistant])).toEqual({
      type: "approval",
      id: "approval-1",
      approved: true,
    });
    expect(planComposerSubmit("deny", [assistant])).toEqual({
      type: "approval",
      id: "approval-1",
      approved: false,
    });
    expect(planComposerSubmit("what else?", [assistant])).toEqual({
      type: "message",
      text: "what else?",
    });
    expect(planComposerSubmit("approve", [message([])])).toEqual({
      type: "message",
      text: "approve",
    });
  });

  it("collects latest approval responses by tool call id", () => {
    const messages = [
      message([
        {
          ...approvalPart,
          state: "approval-responded",
          approval: { ...approvalPart.approval, approved: false },
        },
      ]),
      message([
        {
          ...approvalPart,
          toolCallId: "call-2",
          state: "approval-responded",
          approval: { id: "approval-2", approved: true },
        },
      ]),
    ];
    expect(collectToolApprovalResponses(messages)).toEqual([
      { toolCallId: "call-1", approved: false },
      { toolCallId: "call-2", approved: true },
    ]);
  });

  it("ignores an approval response superseded by a later user message", () => {
    const responded = {
      ...approvalPart,
      state: "approval-responded",
      approval: { ...approvalPart.approval, approved: false },
    };
    const messages = [
      message([responded]),
      {
        id: "user-2",
        role: "user",
        parts: [{ type: "text", text: "what else?" }],
      } as UIMessage,
    ];
    expect(collectToolApprovalResponses(messages)).toEqual([]);
  });

  it("does not offer approval actions for a request superseded by a later user message", () => {
    const oldApproval = message([approvalPart]);
    const normalChat = {
      id: "user-2",
      role: "user",
      parts: [{ type: "text", text: "what else?" }],
    } as UIMessage;
    const latestAssistant = message([
      { type: "text", text: "Here is the answer to your question." },
    ]);
    const messages = [oldApproval, normalChat, latestAssistant];
    expect(findPendingApprovalRequest(messages)).toBeNull();
    expect(planComposerSubmit("deny", messages)).toEqual({
      type: "message",
      text: "deny",
    });
  });

  it("still finds a pending approval request after the latest user message", () => {
    const messages = [
      {
        id: "user-1",
        role: "user",
        parts: [{ type: "text", text: "Find a keyword gap" }],
      } as UIMessage,
      message([approvalPart]),
    ];
    expect(findPendingApprovalRequest(messages)).toEqual({
      id: "approval-1",
      toolCallId: "call-1",
      requestReason: "SEO research: keyword_gap; estimated $0.05.",
    });
    expect(planComposerSubmit("deny", messages)).toEqual({
      type: "approval",
      id: "approval-1",
      approved: false,
    });
  });

  it("detects an approval response awaiting send in the current turn", () => {
    const responded = {
      ...approvalPart,
      state: "approval-responded",
      approval: { ...approvalPart.approval, approved: false },
    };
    expect(
      hasOutstandingApprovalResponse([
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "Find a keyword gap" }],
        } as UIMessage,
        message([responded]),
      ]),
    ).toBe(true);
    expect(
      hasOutstandingApprovalResponse([
        message([responded]),
        message([
          {
            type: "tool-seo_research",
            toolCallId: "call-1",
            state: "output-denied",
          },
        ]),
      ]),
    ).toBe(false);
    expect(hasOutstandingApprovalResponse([message([approvalPart])])).toBe(
      false,
    );
  });

  it("strips superseded approval parts before model conversion but keeps current-turn approvals", () => {
    const responded = {
      ...approvalPart,
      state: "approval-responded",
      approval: { ...approvalPart.approval, approved: true },
    };
    const oldAssistant = message([responded]);
    const user = {
      id: "user-2",
      role: "user",
      parts: [{ type: "text", text: "what else?" }],
    } as UIMessage;
    const currentAssistant = {
      id: "msg-current",
      role: "assistant",
      parts: [approvalPart],
    } as UIMessage;
    const normalized = stripSupersededApprovalParts([
      oldAssistant,
      user,
      currentAssistant,
    ]);
    expect(normalized[0].parts).toEqual([]);
    expect(normalized[1]).toBe(user);
    expect(normalized[2].parts).toEqual([approvalPart]);
    expect(stripSupersededApprovalParts([user, currentAssistant])).toEqual([
      user,
      currentAssistant,
    ]);
  });

  it("does not auto-send for an approval response superseded by a later user message", () => {
    const responded = {
      ...approvalPart,
      state: "approval-responded",
      approval: { ...approvalPart.approval, approved: false },
    };
    expect(
      hasOutstandingApprovalResponse([
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "Find a keyword gap" }],
        } as UIMessage,
        message([responded]),
        {
          id: "user-2",
          role: "user",
          parts: [{ type: "text", text: "later reply" }],
        } as UIMessage,
        message([{ type: "text", text: "answer" }]),
      ]),
    ).toBe(false);
  });

  it("renders approval request reasons as plain text status lines", () => {
    const lines = toolStatusLines([approvalPart] as unknown as UIMessage["parts"]);
    expect(lines).toEqual([
      "Tool seo_research: pending approval — SEO research: keyword_gap; estimated $0.05.",
    ]);
  });
});
