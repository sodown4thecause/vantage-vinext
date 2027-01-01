import type { ToolSet } from "ai";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceChat } from "@/components/workspace-chat";
import { memoryApprovalStore } from "@/lib/chat/approval-store";
import { memoryProfileStore } from "@/lib/chat/profile-store";
import { buildChatSystemPrompt } from "@/lib/chat/prompt";
import { createChatToolApproval, createChatTools } from "@/lib/chat/tools";
import { emptyCounts, type InboxItem } from "@/lib/inbox/items";
import { buildPostSpec } from "@/lib/inbox/spec";

const WS = "11111111-1111-4111-8111-111111111111";
const context = { workspaceId: WS, userId: "u" };
const NOW = new Date("2026-12-31T12:00:00Z");

const item = (n: number, extra: Partial<InboxItem> = {}): InboxItem => {
  const url = extra.url === undefined ? `https://x.com/dev/status/${n}` : extra.url;
  const post = { url: url ?? "", title: `post ${n}`, excerpt: extra.excerpt ?? "How do I debug this?", postedAt: "2026-12-30T10:00:00.000Z", sample: false, provider: "anyapi" };
  return {
    threadId: `33333333-3333-4333-8333-00000000000${n}`, runId: WS, platform: "x", ...post, rank: n, score: 0.5, reason: "fit: asks for help",
    intent: "help", window: "live", action: null, skipReason: null, replyText: null, spec: buildPostSpec(post), ...extra, url,
  };
};
type Tool = { execute: (input: unknown, options: unknown) => Promise<any>; inputSchema: { safeParse: (v: unknown) => { success: boolean } } };
const run = (tools: ToolSet, input: unknown) => (tools.inbox_threads as unknown as Tool).execute(input, { toolCallId: "c", messages: [], context });
const build = (inbox: any) =>
  createChatTools({ lane: "gtm", profileStore: memoryProfileStore, approvalStore: memoryApprovalStore, inbox, now: () => NOW });
const page = (items: InboxItem[]) => vi.fn(async () => ({ items, nextCursor: null, counts: emptyCounts() }));

describe("inbox_threads", () => {
  it("reads the best new threads of the last week for the caller's workspace only", async () => {
    const inbox = page([item(1), item(2)]);
    const tools = await build(inbox);
    const out = await run(tools, { limit: 3, workspaceId: "other" });
    expect(inbox).toHaveBeenCalledWith(WS, expect.objectContaining({ workspaceId: WS, status: "new", sort: "best", limit: 3 }), { postedAfter: "2026-12-24T12:00:00.000Z" });
    expect(out.threads).toHaveLength(2);
    expect(out.threads[0]).toMatchObject({ platform: "X", why: "fit: asks for help", decision: null, draftAllowed: true });
    expect(out.threads[0].post.elements.post.type).toBe("XPost");
    expect(createChatToolApproval({ tools, messageId: "m" })).toMatchObject({ inbox_threads: "not-applicable" });
  });

  it("finds one thread by its link whatever its status or age", async () => {
    const inbox = page([item(1, { action: "use" })]);
    const out = await run(await build(inbox), { url: "https://x.com/dev/status/1" });
    expect(inbox).toHaveBeenCalledWith(WS, expect.objectContaining({ status: "all", limit: 1 }), { url: "https://x.com/dev/status/1" });
    expect(out.threads[0].decision).toBe("use");
  });

  it("does not allow a drafted reply for Hacker News", async () => {
    const out = await run(await build(page([item(1, { url: "https://news.ycombinator.com/item?id=1", platform: "hn" })])), {});
    expect(out.threads[0].draftAllowed).toBe(false);
  });

  it("says so when there is nothing, and hides failures", async () => {
    const none = await run(await build(page([])), {});
    expect(none.threads).toEqual([]);
    expect(none.note).toMatch(/no new threads/i);
    const failed = await run(await build(vi.fn(async () => { throw new Error("secret dsn"); })), {});
    expect(JSON.stringify(failed)).not.toContain("secret");
    expect(failed.error).toBeTruthy();
  });

  it("bounds what reaches the model and the input", async () => {
    const out = await run(await build(page(Array.from({ length: 5 }, (_, n) => item(n, { excerpt: "x".repeat(500), reason: "r".repeat(5000) })))), { limit: 5 });
    expect(JSON.stringify(out).length).toBeLessThan(9000);
    const schema = ((await build(page([]))).inbox_threads as unknown as Tool).inputSchema;
    expect(schema.safeParse({ limit: 50 }).success).toBe(false);
    expect(schema.safeParse({ url: "javascript:alert(1)" }).success).toBe(false);
  });

  it("is named in the prompt with the no-posting and Hacker News rules", () => {
    const prompt = buildChatSystemPrompt({ lane: "gtm", profile: null });
    expect(prompt).toContain("inbox_threads");
    expect(prompt).toMatch(/draftAllowed is false/);
    expect(prompt).toMatch(/cannot post/i);
  });
});

describe("threads in the chat", () => {
  const show = (output: unknown) => renderToStaticMarkup(createElement(WorkspaceChat, {
    workspaceId: WS, lane: "gtm" as const,
    initialMessages: [{ id: "m", role: "assistant" as const, parts: [{ type: "tool-inbox_threads", toolCallId: "c", state: "output-available", input: {}, output } as never] }],
  }));

  it("shows each thread as its platform's post card", () => {
    const html = show({ threads: [{ post: item(1).spec }] });
    expect(html).toContain("@dev");
    expect(html).toContain("How do I debug this?");
    expect(html).toContain('href="https://x.com/dev/status/1"');
  });

  it("ignores malformed output", () => {
    for (const bad of [null, {}, { threads: "x" }, { threads: [null, { post: { root: "a" } }] }]) expect(() => show(bad)).not.toThrow();
  });

  it("starts with the thread the founder came to ask about", () => {
    const html = renderToStaticMarkup(createElement(WorkspaceChat, { workspaceId: WS, lane: "gtm" as const, initialInput: "Should I answer this?" }));
    expect(html).toMatch(/<textarea[^>]*>Should I answer this\?/);
  });
});
