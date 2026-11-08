import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

beforeEach(async () => {
  process.env.VANTAGE_SCAN_BACKEND = "memory";
  vi.resetModules();
  const { resetMemoryScanStore } = await import("@/lib/scan/memory-repository");
  resetMemoryScanStore();
});

describe("workspace console page", () => {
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
