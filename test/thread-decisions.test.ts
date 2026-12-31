import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ThreadCard } from "@/app/workspace/thread-queue";
import { buildEditDiff, decisionFields, decisionSchema, sha256Hex } from "@/lib/threads/decisions";

const id = "00000000-0000-4000-8000-000000000001";
const target = { workspaceId: id, threadId: id, runId: id };

describe("thread decisions", () => {
  it("needs a known reason to skip and text to save an own reply", () => {
    expect(decisionSchema.safeParse({ ...target, action: "use" }).success).toBe(true);
    expect(decisionSchema.safeParse({ ...target, action: "skip", skipReason: "already-answered" }).success).toBe(true);
    expect(decisionSchema.safeParse({ ...target, action: "edit", replyText: "Try this." }).success).toBe(true);
    expect(decisionSchema.safeParse({ ...target, action: "skip" }).success).toBe(false);
    expect(decisionSchema.safeParse({ ...target, action: "skip", skipReason: "boring" }).success).toBe(false);
    expect(decisionSchema.safeParse({ ...target, action: "edit", replyText: "  " }).success).toBe(false);
  });

  it("shows the thread, its choices and what was chosen, and links only https", () => {
    const html = renderToStaticMarkup(createElement(ThreadCard, {
      thread: {
        threadId: id, runId: id, rank: 1, url: "javascript:alert(1)", title: "Need first users", source: "anyapi",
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

  it("links an https thread", () => {
    const url = "https://www.reddit.com/comments/abc1/";
    const html = renderToStaticMarkup(createElement(ThreadCard, {
      thread: {
        threadId: id, runId: id, rank: 1, url, title: "t", source: "anyapi", excerpt: "e",
        postedAt: "2026-12-24T00:00:00.000Z", action: null, skipReason: null, replyText: null,
      },
      onChoose: () => {},
    }));
    expect(html).toContain(`href="${url}"`);
  });
});

describe("decision provenance helpers", () => {
  it("hashes reply text deterministically and diffs edits", async () => {
    expect(await sha256Hex("Try this.")).toBe(await sha256Hex("Try this."));
    expect(await sha256Hex("Try this.")).toHaveLength(64);
    expect(buildEditDiff("", "Try this.")).toBe("+ Try this.");
    expect(buildEditDiff("Try this.", "Try that.")).toBe("- Try this.\n+ Try that.");
  });
});

describe("not for me", () => {
  it("is its own choice, without a skip reason", () => {
    const ids = { workspaceId: "11111111-1111-4111-8111-111111111111", threadId: "22222222-2222-4222-8222-222222222222", runId: "33333333-3333-4333-8333-333333333333" };
    expect(decisionSchema.safeParse({ ...ids, action: "not_for_me" }).success).toBe(true);
  });
});

describe("a saved reply", () => {
  it("survives choosing something else, and is replaced only by a new edit", async () => {
    const used = await decisionFields({ ...target, action: "use" }, "Old text.", "m");
    expect(Object.keys(used)).not.toContain("replyText");
    expect(Object.keys(used)).not.toContain("draftHash");
    expect(await decisionFields({ ...target, action: "edit", replyText: "New." }, "Old text.", "m"))
      .toMatchObject({ replyText: "New.", editDiff: "- Old text.\n+ New." });
  });
});
