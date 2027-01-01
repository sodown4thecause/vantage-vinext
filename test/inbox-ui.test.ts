import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { InboxView, type InboxViewProps } from "@/components/inbox/inbox";
import { emptyCounts, type InboxItem } from "@/lib/inbox/items";
import { buildPostSpec } from "@/lib/inbox/spec";
import { keyAction, saveChoice, setDecision, stepSelection, withSaved, type InboxList, type SavedChoice } from "@/lib/inbox/state";

const WS = "11111111-1111-4111-8111-111111111111";

const item = (n: number, extra: Partial<InboxItem> = {}): InboxItem => ({
  threadId: `t${n}`, runId: `r${n}`, platform: "x", url: `https://x.com/dev/status/${n}`,
  title: `Question ${n}`, excerpt: `Question ${n}`, postedAt: "2026-12-30T10:00:00.000Z", sample: false,
  rank: n, score: 0.62, reason: "fit: asks for this", intent: "help", window: "live",
  action: null, skipReason: null, replyText: null,
  spec: buildPostSpec({ url: `https://x.com/dev/status/${n}`, title: `Question ${n}`, excerpt: `Question ${n}`,
    postedAt: null, sample: false, provider: "anyapi" }),
  ...extra,
});

const list = (...items: InboxItem[]): InboxList => ({
  items, counts: { ...emptyCounts(), x: items.length }, nextCursor: null,
});

describe("decisions", () => {
  it("updates the item and the chip count, and keeps the item on screen", () => {
    const next = setDecision(list(item(1), item(2)), "new", "t1", { action: "skip", skipReason: "already-answered", replyText: null });
    expect(next.items.map(i => i.action)).toEqual(["skip", null]);
    expect(next.counts.x).toBe(1);
    expect(setDecision(next, "new", "t1", { action: null, skipReason: null, replyText: null }).counts.x).toBe(2);
    expect(setDecision(list(item(1)), "all", "t1", { action: "use", skipReason: null, replyText: null }).counts.x).toBe(1);
  });

  const run = async (fetchImpl: typeof fetch, before = list(item(1, { action: "edit", replyText: "Old." }))) => {
    let current = before;
    const seen: Array<string | null> = [];
    const ok = await saveChoice({
      workspaceId: WS, tab: "answering", item: before.items[0]!, choice: { action: "skip", skipReason: "already-answered" },
      fetchImpl, update: (change) => { current = change(current); seen.push(current.items[0]!.action); },
    });
    return { ok, current, seen };
  };

  it("corrects a page that was read before the choice was saved", async () => {
    const saved: SavedChoice[] = [];
    await saveChoice({
      workspaceId: WS, tab: "new", item: item(1), choice: { action: "use" }, fetchImpl: async () => new Response("{}"),
      update: () => {}, onSaved: (choice) => saved.push(choice),
    });
    const page = withSaved(list(item(1), item(2)), "new", saved);
    expect(page.items.map((i) => i.action)).toEqual(["use", null]);
    expect(page.counts.x).toBe(1);
  });

  it("shows the choice at once and posts it to the existing decision API", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}"));
    const { ok, current, seen } = await run(fetchImpl);
    expect(ok).toBe(true);
    expect(seen[0]).toBe("skip");
    expect(current.items[0]).toMatchObject({ action: "skip", skipReason: "already-answered", replyText: "Old." });
    const [url, init] = fetchImpl.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("/api/workspace/threads");
    expect(JSON.parse(String(init.body))).toEqual({
      workspaceId: WS, threadId: "t1", runId: "r1", action: "skip", skipReason: "already-answered",
    });
  });

  it.each([
    ["a refused save", async () => new Response("{}", { status: 500 })],
    ["a network error", async () => { throw new Error("offline"); }],
  ])("rolls back after %s", async (_name, fetchImpl) => {
    const { ok, current, seen } = await run(fetchImpl as never);
    expect(ok).toBe(false);
    expect(seen).toEqual(["skip", "edit"]);
    expect(current.items[0]).toMatchObject({ action: "edit", replyText: "Old.", skipReason: null });
    expect(current.counts.x).toBe(1);
  });
});

describe("keyboard", () => {
  it("maps j, k, enter and u, and stays out of the way", () => {
    const key = (name: string, extra: Record<string, boolean> = {}) => keyAction({ key: name, ...extra });
    expect([key("j"), key("k"), key("Enter"), key("u"), key("q")]).toEqual(["next", "previous", "open", "back", null]);
    expect(key("j", { typing: true })).toBeNull();
    expect(key("j", { ctrlKey: true })).toBeNull();
    expect(key("Enter", { onControl: true })).toBeNull();
    expect(key("j", { onControl: true })).toBe("next");
  });

  it("steps through the list without wrapping", () => {
    expect(stepSelection(["a", "b"], null, 1)).toBe("a");
    expect(stepSelection(["a", "b"], "a", 1)).toBe("b");
    expect(stepSelection(["a", "b"], "b", 1)).toBe("b");
    expect(stepSelection(["a", "b"], "a", -1)).toBe("a");
    expect(stepSelection([], null, 1)).toBeNull();
  });
});

const noop = () => {};
const view = (extra: Partial<InboxViewProps> = {}) => renderToStaticMarkup(createElement(InboxView, {
  workspaceId: WS, list: list(item(1), item(2)), tab: "new", platform: null, sort: "newest", state: "ready",
  selectedId: "t1", open: false, saving: false, notice: "", draft: "", onTab: noop, onPlatform: noop, onSort: noop,
  onSelect: noop, onBack: noop, onMore: noop, onRetry: noop, onChoose: noop, onDraft: noop, onCopy: noop, ...extra,
}));

describe("inbox view", () => {
  it("shows chips with counts, status tabs, the post, why it was picked and safe actions", () => {
    const html = view();
    for (const text of ["All platforms", "Reddit", "Hacker News", "Stack Overflow", "New", "Answering", "Skipped",
      "Why this one", "fit: asks for this", "Your reply", "Copy reply", "Open original", "Ask Vantage about this",
      "Use", "Good, not for me", "Already answered", "View on X"]) expect(html).toContain(text);
    expect(html).toContain(`href="/workspace?workspaceId=${WS}&amp;thread=t1"`);
    expect(html).toContain('aria-current="true"');
    expect(html).toContain("focus-visible:ring-2");
    expect(html).not.toMatch(/>(Send|Post|Publish|DM)\b/);
  });

  it("is one column on phones, with a back button when a post is open", () => {
    expect(view()).not.toContain("Back to list");
    expect(view({ open: true })).toContain("Back to list");
  });

  it("warns that Hacker News bans generated replies", () => {
    expect(view()).not.toContain("own words");
    expect(view({ list: list(item(1, { platform: "hn" })) })).toContain("own words");
  });

  it("has loading, empty, error, more and no-more states", () => {
    const empty = list();
    expect(view({ state: "loading", list: empty })).toContain("Loading posts");
    expect(view({ list: empty })).toContain("No new posts yet");
    expect(view({ list: empty, platform: "github" })).toContain("No GitHub posts here");
    const failed = view({ state: "error", list: empty });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Try again");
    expect(view()).toContain("No more posts");
    const more = view({ list: { ...list(item(1)), nextCursor: "abc" } });
    expect(more).toContain("Load more");
    expect(more).not.toContain("No more posts");
  });

  it("disables choices while one is saving and labels samples", () => {
    expect(view({ saving: true })).toMatch(/disabled=""[^>]*>Use</);
    expect(view({ list: list(item(1, { sample: true })) })).toContain("Sample");
  });
});

describe("navigation and page", () => {
  const DEV = "00000000-0000-4000-8000-000000000001";

  it("adds Inbox to the workspace nav", async () => {
    const { WorkspaceFrame } = await import("@/components/workspace-frame");
    const html = renderToStaticMarkup(createElement(WorkspaceFrame, { workspaceId: DEV, active: "inbox", children: null }));
    expect(html).toContain(`href="/workspace/inbox?workspaceId=${DEV}"`);
    expect(html).toMatch(/<h1[^>]*>Inbox<\/h1>/);
  });

  it("renders the inbox page and fails closed", async () => {
    vi.stubEnv("VANTAGE_BACKEND", "memory");
    const { default: InboxPage } = await import("@/app/workspace/inbox/page");
    const html = renderToStaticMarkup(await InboxPage({ searchParams: Promise.resolve({ workspaceId: DEV }) }));
    expect(html).toContain("Loading posts");
    const denied = renderToStaticMarkup(await InboxPage({
      searchParams: Promise.resolve({ workspaceId: "00000000-0000-4000-8000-000000000002" }),
    }));
    expect(denied).toContain("Unable to load this workspace");
    await expect(InboxPage({ searchParams: Promise.resolve({ workspaceId: "nope" }) })).rejects.toThrow("NEXT_REDIRECT");
    vi.unstubAllEnvs();
  }, 30_000); // the first page import is cold
});

describe("keyboard and screen readers", () => {
  it("skips only with a button, not while moving through the reasons", () => {
    const html = view();
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Skip<\/button>/);
    expect(html).toContain("Choose a reason");
  });

  it("can turn the letter keys off, and lets the open post take focus", () => {
    expect(view()).toContain("Turn keys off");
    expect(view({ shortcuts: false })).toContain("Turn keys on");
    expect(view()).toMatch(/aria-label="Open post"[^>]*tabindex="-1"|tabindex="-1"[^>]*aria-label="Open post"/i);
  });
});
