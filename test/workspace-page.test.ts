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
    expect(html).toContain("Ask the GTM workspace");
    expect(html).toContain("Send");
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
