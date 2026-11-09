import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

describe("workspace loading skeleton", () => {
  it("mirrors the frame geometry so lane navigation does not shift layout", async () => {
    const { default: WorkspaceLoading } = await import("@/app/workspace/loading");
    const html = renderToStaticMarkup(createElement(WorkspaceLoading));

    // Same sidebar/main box as WorkspaceFrame: no sidebar collapse on navigation.
    expect(html).toContain("md:flex");
    expect(html).toContain("md:w-56");
    expect(html).toContain("md:h-screen");
    expect(html).toContain("min-w-0 flex-1 px-6 py-8");
    expect(html).toContain("max-w-3xl");
  });

  it("announces loading and respects reduced motion", async () => {
    const { default: WorkspaceLoading } = await import("@/app/workspace/loading");
    const html = renderToStaticMarkup(createElement(WorkspaceLoading));
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading workspace");
    expect(html).toContain("motion-safe:animate-pulse");
  });
});
