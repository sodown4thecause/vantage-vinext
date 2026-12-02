import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
  const { resetMemoryScanStore } = await import("@/lib/scan/memory-repository");
  resetMemoryScanStore();
  const { resetMemoryApprovalsStore } = await import("@/lib/approvals/memory-service");
  resetMemoryApprovalsStore();
});

describe("workspace console page", () => {
  it("shows the three workflow questions as the composer's entry points", async () => {
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const element = await WorkspacePage({
      searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain("asking for what I sell right now?");
    expect(html).toContain("Where do Google and ChatGPT send people instead of you?");
    expect(html).toContain("What should I publish this week?");
    expect(html).toContain("Coming soon");
  });

  it("renders the first-scan state for an authorized workspace", async () => {
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const element = await WorkspacePage({
      searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain("First scan");
    expect(html).toContain("Not started");
  });

  it("shows the run once a scan is queued", async () => {
    const { startFirstScan } = await import("@/lib/scan/memory-repository");
    await startFirstScan(DEV_WORKSPACE_ID);
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const element = await WorkspacePage({
      searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain("Queued");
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

describe("workspace console saved items", () => {
  it("lists saved artifacts and shows an empty state", async () => {
    process.env.VANTAGE_BACKEND = "memory";
    vi.resetModules();
    const { resetMemoryStores } = await import("@/lib/workspace/memory-backend");
    resetMemoryStores();

    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const empty = renderToStaticMarkup(
      await WorkspacePage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(empty).toContain("Saved items");
    expect(empty).toContain("Nothing saved yet");

    const { createArtifact } = await import("@/lib/workspace/memory-backend");
    await createArtifact(DEV_WORKSPACE_ID, {
      lane: "gtm",
      title: "Board refresh: pricing page",
      blocks: [{ type: "text", text: "Keep this." }],
    });

    const filled = renderToStaticMarkup(
      await WorkspacePage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(filled).toContain("Board refresh: pricing page");
    expect(filled).toContain("GTM");
  });
});

describe("workspace console approvals", () => {
  it("renders the Approvals section with an empty state", async () => {
    const { resetMemoryStores } = await import("@/lib/workspace/memory-backend");
    resetMemoryStores();
    const { resetMemoryApprovalsStore } = await import("@/lib/approvals/memory-service");
    resetMemoryApprovalsStore();

    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const html = renderToStaticMarkup(
      await WorkspacePage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(html).toContain("Approvals");
    expect(html).toContain("No pending approvals.");
  });

  it("renders a seeded approval", async () => {
    const { resetMemoryStores } = await import("@/lib/workspace/memory-backend");
    resetMemoryStores();
    const { resetMemoryApprovalsStore, getMemoryApprovalStore } = await import(
      "@/lib/approvals/memory-service"
    );
    resetMemoryApprovalsStore();
    const { requestApproval } = await import("@/lib/agents/approvals");
    requestApproval(getMemoryApprovalStore(), {
      context: { workspaceId: DEV_WORKSPACE_ID, sourceKey: "forums" },
      provider: "firecrawl",
      action: "search",
      estimateUsd: 0.02,
    });

    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const html = renderToStaticMarkup(
      await WorkspacePage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(html).toContain("Approvals");
    expect(html).toContain("firecrawl / search");
  });

});
