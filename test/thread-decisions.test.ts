import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ThreadCard } from "@/app/workspace/thread-queue";
import { decisionSchema } from "@/lib/threads/decisions";

const id = "00000000-0000-4000-8000-000000000001";
const target = { workspaceId: id, threadId: id, runId: id };

describe("thread decisions", () => {
  it("needs a known reason to skip and text to save an own reply", () => {
    expect(decisionSchema.safeParse({ ...target, action: "use" }).success).toBe(true);
    expect(decisionSchema.safeParse({ ...target, action: "skip" }).success).toBe(false);
    expect(decisionSchema.safeParse({ ...target, action: "skip", skipReason: "boring" }).success).toBe(false);
    expect(decisionSchema.safeParse({ ...target, action: "edit", replyText: "  " }).success).toBe(false);
  });

  it("shows the thread, its choices and what was chosen, and links only https", () => {
    const html = renderToStaticMarkup(createElement(ThreadCard, {
      thread: {
        threadId: id, runId: id, rank: 1, url: "javascript:alert(1)", title: "Need first users", source: "monid",
        excerpt: "body", postedAt: "2026-12-24T00:00:00.000Z", action: "skip",
        skipReason: "already-answered", replyText: null,
      },
      onChoose: () => {},
    }));
    expect(html).toContain("Need first users");
    expect(html).toContain("Skipped");
    expect(html).toContain("Use");
    expect(html).toContain("Edit");
    expect(html).toContain("Already answered");
    expect(html).not.toContain("javascript:");
  });
});
