import { afterEach, describe, expect, it } from "vitest";

/**
 * Issue #82: free-pilot public entry-point parity. Every public route named
 * in docs/cutover.md must answer with tested parity or an intentional
 * free-pilot redirect — never a silent 404 — and public branding is
 * ContextForDev, never the internal repo name.
 */

const ORIGINAL_APP_URL = process.env.NEXT_PUBLIC_APP_URL;

afterEach(() => {
  if (ORIGINAL_APP_URL === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
  else process.env.NEXT_PUBLIC_APP_URL = ORIGINAL_APP_URL;
});

describe("legacy public entry points", () => {
  it("redirects the legacy /auth/sign-up URL to the invite-safe sign-in page", async () => {
    const { GET } = await import("@/app/auth/sign-up/route");
    const res = GET();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/sign-in");
  });

  it("redirects /tour to the home page worked example", async () => {
    const { GET } = await import("@/app/tour/route");
    const res = GET();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/#example");
  });

  it("redirects /launch to the home page instead of 404ing", async () => {
    const { GET } = await import("@/app/launch/route");
    const res = GET();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
  });
});

describe("public site identity", () => {
  it("uses the hosted service name, not the internal repo name", async () => {
    const { SITE_NAME } = await import("@/lib/site");
    expect(SITE_NAME).toBe("ContextForDev");
  });

  it("derives the site URL from NEXT_PUBLIC_APP_URL and strips trailing slashes", async () => {
    const { siteUrl } = await import("@/lib/site");
    process.env.NEXT_PUBLIC_APP_URL = "https://staging.example/";
    expect(siteUrl()).toBe("https://staging.example");
    delete process.env.NEXT_PUBLIC_APP_URL;
    expect(siteUrl()).toBe("https://contextfor.dev");
  });

  it("builds absolute URLs for feeds, sitemaps and llms.txt", async () => {
    const { absoluteUrl } = await import("@/lib/site");
    process.env.NEXT_PUBLIC_APP_URL = "https://example.dev";
    expect(absoluteUrl("/")).toBe("https://example.dev/");
    expect(absoluteUrl("/blog/rss.xml")).toBe("https://example.dev/blog/rss.xml");
    expect(absoluteUrl("blog")).toBe("https://example.dev/blog");
  });
});
