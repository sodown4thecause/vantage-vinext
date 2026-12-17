import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import {
  extractUIMessageText,
  mergeChatMessages,
  storedMessagesToUIMessages,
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
