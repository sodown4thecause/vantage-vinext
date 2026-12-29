import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { GSC_SCOPE } from "@/lib/integrations/google-search-console/config";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  process.env.GSC_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 4).toString("base64");
  vi.resetModules();
  const { resetMemoryGscConnections } = await import(
    "@/lib/integrations/google-search-console/connections"
  );
  resetMemoryGscConnections();
});

async function renderPage(
  params: { workspaceId?: string; connected?: string; gsc_error?: string } = {},
) {
  const { default: Page } = await import(
    "@/app/workspace/seo/google-search-console/page"
  );
  const element = await Page({ searchParams: Promise.resolve(params) });
  return renderToStaticMarkup(element);
}

describe("Google Search Console workspace page", () => {
  it("shows the connect action when Search Console is not connected", async () => {
    const html = await renderPage({ workspaceId: DEV_WORKSPACE_ID });
    expect(html).toContain("Google Search Console");
    expect(html).toContain("Connect Google Search Console");
    expect(html).toContain(
      `/api/integrations/google-search-console/connect?workspaceId=${DEV_WORKSPACE_ID}`,
    );
    expect(html).not.toContain("Unable to load this workspace");
  });

  it("shows the property picker state after connecting", async () => {
    const { memoryGscConnectionStore } = await import(
      "@/lib/integrations/google-search-console/connections"
    );
    await memoryGscConnectionStore.upsert({
      workspaceId: DEV_WORKSPACE_ID,
      userId: "dev-user",
      encryptedRefreshToken: "v1.ciphertext.value",
      selectedSiteUrl: "https://example.com/",
      scopes: [GSC_SCOPE],
      connectedAt: new Date("2026-12-29T08:00:00.000Z"),
      updatedAt: new Date("2026-12-29T08:00:00.000Z"),
    });
    const html = await renderPage({
      workspaceId: DEV_WORKSPACE_ID,
      connected: "1",
    });
    expect(html).toContain(
      "Google Search Console connected. Choose the property to use.",
    );
    expect(html).toContain("Reconnect");
    expect(html).toContain("Loading Search Console properties...");
    expect(html).toContain("2026-12-29");
    expect(html).not.toContain("v1.ciphertext.value");
  });

  it("explains OAuth errors without leaking details", async () => {
    const html = await renderPage({
      workspaceId: DEV_WORKSPACE_ID,
      gsc_error: "access_denied",
    });
    expect(html).toContain("Google sign-in was cancelled.");
    const unknown = await renderPage({
      workspaceId: DEV_WORKSPACE_ID,
      gsc_error: "something_else",
    });
    expect(unknown).toContain("Could not connect Google Search Console. Try again.");
  });

  it("fails closed for a workspace the caller cannot access and redirects bad ids", async () => {
    const denied = await renderPage({ workspaceId: OTHER_WORKSPACE_ID });
    expect(denied).toContain("Unable to load this workspace");
    await expect(renderPage({ workspaceId: "not-a-uuid" })).rejects.toThrow(
      "NEXT_REDIRECT",
    );
  });

  it("links to the connection page from the SEO lane", async () => {
    const { default: SeoPage } = await import("@/app/workspace/seo/page");
    const html = renderToStaticMarkup(
      await SeoPage({
        searchParams: Promise.resolve({ workspaceId: DEV_WORKSPACE_ID }),
      }),
    );
    expect(html).toContain(
      `/workspace/seo/google-search-console?workspaceId=${DEV_WORKSPACE_ID}`,
    );
    expect(html).toContain("Message the SEO workspace");
  });
});
