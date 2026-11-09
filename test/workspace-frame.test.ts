import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

describe("WorkspaceFrame", () => {
  it("renders lane nav with aria-current and a skip link", async () => {
    const { WorkspaceFrame } = await import("@/components/workspace-frame");
    const html = renderToStaticMarkup(
      createElement(WorkspaceFrame, {
        workspaceId: DEV_WORKSPACE_ID,
        active: "gtm",
        children: createElement("p", null, "body"),
      }),
    );
    expect(html).toContain('href="#main"');
    expect(html).toContain('id="main"');
    expect(html).toContain("GTM");
    expect(html).toContain("SEO");
    expect(html).toContain("GEO");
    expect(html).toContain("Content");
    expect(html).toContain('aria-current="page"');
    expect(html).toContain(`/workspace?workspaceId=${DEV_WORKSPACE_ID}`);
    expect(html).toContain(`/workspace/seo?workspaceId=${DEV_WORKSPACE_ID}`);
    expect(html).toContain("body");
  });
});

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
  const { resetMemoryScanStore } = await import("@/lib/scan/memory-repository");
  resetMemoryScanStore();
});

describe("workspace lane pages", () => {
  it("renders SEO placeholder from the roster and fails closed on bad access", async () => {
    const { default: SeoPage } = await import("@/app/workspace/seo/page");
    const html = renderToStaticMarkup(
      await SeoPage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(html).toContain("SEO");
    expect(html).toContain("SeoResearchAgent");
    expect(html).toContain("planned");

    const denied = renderToStaticMarkup(
      await SeoPage({ searchParams: Promise.resolve({ workspaceId: "00000000-0000-4000-8000-000000000002" }) }),
    );
    expect(denied).toContain("Unable to load this workspace");
  });

  it("renders GEO and Content placeholders from the roster", async () => {
    const { default: GeoPage } = await import("@/app/workspace/geo/page");
    const { default: ContentPage } = await import("@/app/workspace/content/page");
    const geo = renderToStaticMarkup(
      await GeoPage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(geo).toContain("GEO");
    expect(geo).toContain("ChatGptGeoAgent");

    const content = renderToStaticMarkup(
      await ContentPage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(content).toContain("Content");
    expect(content).toContain("BlogDraftAgent");
  });
});
