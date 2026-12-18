import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

/** Anchors only, so the skip link's href="#main" cannot satisfy a lane assertion. */
function anchors(html: string): string[] {
  return html.match(/<a\b[^>]*>/g) ?? [];
}

describe("WorkspaceFrame", () => {
  it("renders a skip link and all four lane links carrying the workspace", async () => {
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
    expect(html).toContain("body");

    const hrefs = anchors(html).map((tag) => /href="([^"]*)"/.exec(tag)?.[1] ?? "");
    for (const path of ["/workspace", "/workspace/seo", "/workspace/geo", "/workspace/content"]) {
      expect(hrefs).toContain(`${path}?workspaceId=${DEV_WORKSPACE_ID}`);
    }
  });

  it("marks exactly the active lane with aria-current", async () => {
    const { WorkspaceFrame } = await import("@/components/workspace-frame");
    const render = (active: "gtm" | "seo" | "geo" | "content") =>
      renderToStaticMarkup(
        createElement(WorkspaceFrame, { workspaceId: DEV_WORKSPACE_ID, active, children: null }),
      );

    const cases = [
      ["gtm", "/workspace"],
      ["seo", "/workspace/seo"],
      ["geo", "/workspace/geo"],
      ["content", "/workspace/content"],
    ] as const;

    for (const [active, path] of cases) {
      const html = render(active);
      const current = anchors(html).filter((tag) => tag.includes('aria-current="page"'));
      expect(current, `aria-current count for ${active}`).toHaveLength(1);
      expect(current[0]).toContain(`href="${path}?workspaceId=${DEV_WORKSPACE_ID}"`);
    }
  });

  it("renders the dark Eve-style shell with logo, lane nav and home links", async () => {
    const { WorkspaceFrame } = await import("@/components/workspace-frame");
    const html = renderToStaticMarkup(
      createElement(WorkspaceFrame, {
        workspaceId: DEV_WORKSPACE_ID,
        active: "gtm",
        children: null,
      }),
    );
    expect(html).toContain("bg-[#08090b]");
    expect(html).toContain("ContextForDev");
    expect(html).toContain('aria-label="ContextForDev home"');
    expect(html).toContain('aria-label="Workspace lanes"');
    expect(html).toContain("<svg");
    expect(anchors(html).some((tag) => tag.includes('href="/"'))).toBe(true);
    // No session store exists yet; don't render a link that claims to start one.
    expect(html).not.toContain("New session");
  });

  it("keeps the main landmark focusable for the skip link", async () => {
    const { WorkspaceFrame } = await import("@/components/workspace-frame");
    const html = renderToStaticMarkup(
      createElement(WorkspaceFrame, {
        workspaceId: DEV_WORKSPACE_ID,
        active: "gtm",
        children: null,
      }),
    );
    expect(html).toContain('tabindex="-1"');
  });
});

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
  const { resetMemoryScanStore } = await import("@/lib/scan/memory-repository");
  resetMemoryScanStore();
});

describe("workspace lane pages", () => {
  it("renders the SEO chat and fails closed on bad access", async () => {
    const { default: SeoPage } = await import("@/app/workspace/seo/page");
    const html = renderToStaticMarkup(
      await SeoPage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(html).toContain("SEO");
    expect(html).toContain("Workspace chat");
    expect(html).toContain("Message the SEO workspace");

    const denied = renderToStaticMarkup(
      await SeoPage({
        searchParams: Promise.resolve({ workspaceId: "00000000-0000-4000-8000-000000000002" }),
      }),
    );
    expect(denied).toContain("Unable to load this workspace");
    expect(denied).not.toContain('aria-label="Workspace lanes"');
  });

  it("renders GEO and Content chats", async () => {
    const { default: GeoPage } = await import("@/app/workspace/geo/page");
    const { default: ContentPage } = await import("@/app/workspace/content/page");
    const geo = renderToStaticMarkup(
      await GeoPage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(geo).toContain("GEO");
    expect(geo).toContain("Message the GEO workspace");

    const content = renderToStaticMarkup(
      await ContentPage({ searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }) }),
    );
    expect(content).toContain("Content");
    expect(content).toContain("Message the CONTENT workspace");
  });

  it("redirects instead of throwing when workspaceId is invalid or repeated", async () => {
    const { default: SeoPage } = await import("@/app/workspace/seo/page");
    // An empty object is no longer an error: it is the post-sign-in landing and
    // resolves the session's workspace (see test/workspace-landing.test.ts).
    const invalid = [{ workspaceId: "not-a-uuid" }, { workspaceId: ["not-a-uuid", "also-not"] }];
    for (const params of invalid) {
      await expect(
        SeoPage({ searchParams: Promise.resolve(params) }),
        JSON.stringify(params),
      ).rejects.toThrow("NEXT_REDIRECT");
    }
  });

  it("takes the first value when workspaceId repeats and the first one is valid", async () => {
    const { default: SeoPage } = await import("@/app/workspace/seo/page");
    const html = renderToStaticMarkup(
      await SeoPage({
        searchParams: Promise.resolve({
          workspaceId: [DEV_WORKSPACE_ID, "00000000-0000-4000-8000-000000000002"],
        }),
      }),
    );
    expect(html).toContain("Message the SEO workspace");
  });

  it("tolerates surrounding whitespace in a single workspaceId value", async () => {
    const { default: SeoPage } = await import("@/app/workspace/seo/page");
    const html = renderToStaticMarkup(
      await SeoPage({
        searchParams: Promise.resolve({ workspaceId: `  ${DEV_WORKSPACE_ID} ` }),
      }),
    );
    expect(html).toContain("Message the SEO workspace");
  });
});
