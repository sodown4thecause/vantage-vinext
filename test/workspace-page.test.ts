import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
});

describe("workspace console page", () => {
  it("renders the GTM text chat for an authorized workspace", async () => {
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const element = await WorkspacePage({
      searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain('aria-label="Workspace chat"');
    expect(html).toContain('placeholder="Ask anything..."');
    expect(html).toContain("Message the GTM workspace");
    expect(html).toContain("Send");
    expect(html).toContain("Reviewed learning");
  });

  it("loads stored chat history as initial messages on reload", async () => {
    const { memoryMessageStore } = await import("@/lib/chat/message-store");
    await memoryMessageStore.append(DEV_WORKSPACE_ID, [
      {
        id: "11111111-1111-4111-8111-111111111111",
        lane: "gtm",
        role: "user",
        parts: [{ type: "text", text: "Remember this thread" }],
      },
    ]);
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const element = await WorkspacePage({
      searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain("Remember this thread");
  });

  it("shows prompts chosen for this workspace above the composer on first paint", async () => {
    const { loadSuggestedPrompts } = await import("@/lib/prompts/load");
    const { memoryMessageStore } = await import("@/lib/chat/message-store");
    const [first] = await loadSuggestedPrompts(DEV_WORKSPACE_ID, "gtm");
    await memoryMessageStore.append(DEV_WORKSPACE_ID, [
      { lane: "gtm", role: "user", parts: [{ type: "text", text: first.prompt }] },
    ]);
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const html = renderToStaticMarkup(
      await WorkspacePage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    const chips = await loadSuggestedPrompts(DEV_WORKSPACE_ID, "gtm");
    for (const chip of chips) expect(html).toContain(chip.label.replace(/'/g, "&#x27;"));
  });

  it("puts the thread from the inbox link in the composer, and ignores an unknown one", async () => {
    const threadId = "33333333-3333-4333-8333-000000000001";
    const lookup = vi.fn(async () => "https://x.com/dev/status/1" as string | null);
    vi.doMock("@/lib/inbox/store", () => ({ threadUrl: lookup }));
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const show = async (thread: string) =>
      renderToStaticMarkup(await WorkspacePage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID, thread }) }));
    expect(await show(threadId)).toMatch(/<textarea[^>]*>[^<]*https:\/\/x\.com\/dev\/status\/1/);
    expect(lookup).toHaveBeenCalledWith(DEV_WORKSPACE_ID, threadId);
    lookup.mockResolvedValue(null);
    expect(await show(threadId)).toMatch(/<textarea[^>]*><\/textarea>/);
    lookup.mockClear();
    await show("not-a-thread");
    expect(lookup).not.toHaveBeenCalled();
    vi.doUnmock("@/lib/inbox/store");
  });

  it("does not render the old dashboard cards", async () => {
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const element = await WorkspacePage({
      searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).not.toContain("First scan");
    expect(html).not.toContain("Saved items");
    expect(html).not.toContain("Approvals");
  });

  it("fails closed for a workspace the caller cannot access", async () => {
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const element = await WorkspacePage({
      searchParams: Promise.resolve({
        workspaceId: "00000000-0000-4000-8000-000000000002",
      }),
    });
    expect(renderToStaticMarkup(element)).toContain("Unable to load this workspace");
  });
});
