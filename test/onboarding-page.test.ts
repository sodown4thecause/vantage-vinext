import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV = "00000000-0000-4000-8000-000000000001";

beforeEach(() => {
  vi.stubEnv("VANTAGE_BACKEND", "memory");
  vi.stubEnv("VANTAGE_ONBOARDING", "on");
  vi.resetModules();
});

async function page(workspaceId = DEV, extra: { profile?: string } = {}) {
  const { default: Page } = await import("@/app/workspace/page");
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ workspaceId, ...extra }) }));
}

describe("workspace page onboarding", () => {
  it("shows the chat full screen, without the frame, until onboarding is done", async () => {
    const { memoryOnboardingStore, resetMemoryOnboarding } = await import("@/lib/onboarding/store");
    resetMemoryOnboarding();
    const html = await page();
    expect(html).toContain("What is your website?");
    expect(html).not.toContain('aria-label="Workspace lanes"');
    await memoryOnboardingStore.save(DEV, { step: "done", answers: {}, completedAt: "2027-01-02T00:00:00.000Z" }, false);
    expect(await page()).toContain('aria-label="Workspace chat"');
    expect(await page()).toContain(`/workspace?workspaceId=${DEV}&amp;profile=1`);
    expect(await page(DEV, { profile: "1" })).toContain("Onboarding conversation");
  }, 60_000);

  it("keeps today's workspace for one that already chats", async () => {
    const { memoryMessageStore, resetMemoryMessageStore } = await import("@/lib/chat/message-store");
    resetMemoryMessageStore();
    await memoryMessageStore.append(DEV, [{ lane: "gtm", role: "user", parts: [{ type: "text", text: "hello" }] }]);
    expect(await page()).toContain('aria-label="Workspace chat"');
  }, 60_000);

  it("still fails closed for another workspace", async () => {
    expect(await page("00000000-0000-4000-8000-000000000002")).toContain("Unable to load this workspace");
  }, 60_000);
});
