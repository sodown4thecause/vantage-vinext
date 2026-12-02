import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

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

describe("/pricing free-pilot page", () => {
  it("renders an honest free-pilot page and never a checkout CTA", async () => {
    const { default: PricingPage } = await import("@/app/pricing/page");
    const html = renderToStaticMarkup(createElement(PricingPage));

    expect(html).toMatch(/free pilot/i);
    expect(html).toMatch(/invite-only/i);
    expect(html).toContain('href="/sign-in"');

    // Zero paid CTAs: no form, no price, no upgrade, no billing route, no Polar.
    expect(html).not.toContain("<form");
    expect(html).not.toMatch(/\$\s?\d/);
    expect(html).not.toMatch(/upgrade/i);
    expect(html).not.toContain("/api/billing");
    expect(html).not.toMatch(/polar/i);
  });

  it("carries indexable metadata with a /pricing canonical", async () => {
    const { metadata } = await import("@/app/pricing/page");
    expect(metadata.title).toBe("Pricing");
    expect(metadata.alternates?.canonical).toBe("/pricing");
    expect(metadata.description ?? "").not.toMatch(/vantage/i);
  });
});

describe("public branding is ContextForDev, not the internal repo name", () => {
  it("sign-in page headlines the hosted service name", async () => {
    const { default: SignInPage } = await import("@/app/sign-in/page");
    const element = await SignInPage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("Sign in to ContextForDev");
    expect(html).not.toMatch(/vantage/i);
  });

  it("blog index metadata carries no internal name", async () => {
    const { metadata } = await import("@/app/blog/page");
    expect(metadata.description ?? "").toContain("ContextForDev");
    expect(metadata.description ?? "").not.toMatch(/vantage/i);
  });

  it("published MDX content carries no internal name", async () => {
    const { readFileSync } = await import("node:fs");
    const post = readFileSync("content/blog/client-zero.mdx", "utf8");
    expect(post).not.toMatch(/vantage/i);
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
