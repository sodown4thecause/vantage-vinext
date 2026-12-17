import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import { extractUIMessageText } from "@/lib/chat/messages";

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
