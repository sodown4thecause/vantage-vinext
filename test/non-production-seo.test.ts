import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ENV_KEYS = ["SITE_URL", "NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_APP_URL"] as const;
const originalEnv: Record<string, string | undefined> = {};

function clearOriginEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

function setOrigin(url: string) {
  clearOriginEnv();
  process.env.NEXT_PUBLIC_APP_URL = url;
}

beforeEach(() => {
  vi.resetModules();
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
  clearOriginEnv();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.resetModules();
});

const STAGING_ORIGIN = "https://vantage-vinext-staging.test-account.workers.dev";

describe("non-production robots/sitemap", () => {
  it("serves Disallow: / and noindex for the staging workers.dev host", async () => {
    setOrigin(STAGING_ORIGIN);
    const { GET } = await import("@/app/robots.txt/route");
    const res = GET();
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(body).toContain("User-agent: *");
    expect(body).toContain("Disallow: /");
    expect(body).not.toContain("Allow: /");
    expect(body).not.toContain("Sitemap:");
    expect(body).not.toContain(STAGING_ORIGIN);
  });

  it("serves an empty noindex sitemap for the staging workers.dev host", async () => {
    setOrigin(STAGING_ORIGIN);
    const { GET } = await import("@/app/sitemap.xml/route");
    const res = GET();
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(body).toContain("<urlset");
    expect(body).not.toContain("<loc>");
    expect(body).not.toContain("workers.dev");
  });

  it("treats any other non-production origin (for example localhost) as noindex too", async () => {
    setOrigin("http://localhost:3000");
    const robots = await (await import("@/app/robots.txt/route")).GET().text();
    const sitemap = await (await import("@/app/sitemap.xml/route")).GET().text();

    expect(robots).toContain("Disallow: /");
    expect(sitemap).not.toContain("<loc>");
  });

  it("adds noindex robots metadata to the root layout outside production", async () => {
    setOrigin(STAGING_ORIGIN);
    const { metadata } = await import("@/app/layout");
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
  });
});

describe("production robots/sitemap unchanged", () => {
  it("keeps the crawlable production policy on https://contextfor.dev", async () => {
    setOrigin("https://contextfor.dev");
    const { GET: robotsGET } = await import("@/app/robots.txt/route");
    const robotsRes = robotsGET();
    const robots = await robotsRes.text();

    expect(robotsRes.headers.get("x-robots-tag")).toBeNull();
    expect(robots).toContain("Allow: /");
    expect(robots).toContain("Disallow: /api/");
    expect(robots).toContain("Sitemap: https://contextfor.dev/sitemap.xml");

    const { GET: sitemapGET } = await import("@/app/sitemap.xml/route");
    const sitemapRes = sitemapGET();
    const sitemap = await sitemapRes.text();

    expect(sitemapRes.headers.get("x-robots-tag")).toBeNull();
    expect(sitemap).toContain("<loc>https://contextfor.dev/</loc>");
    expect(sitemap).toContain("<loc>https://contextfor.dev/pricing</loc>");
  });

  it("leaves production root metadata without a noindex override", async () => {
    setOrigin("https://contextfor.dev");
    const { metadata } = await import("@/app/layout");
    expect(metadata.robots).toBeUndefined();
  });
});
