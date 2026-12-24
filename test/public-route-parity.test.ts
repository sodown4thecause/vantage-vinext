import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { startPreviewServer, type PreviewServer } from "./helpers/worker-preview";

import type { BlogPost } from "@/lib/blog/types";

/**
 * Issue #82: free-pilot public entry-point parity. Every public route named
 * in docs/cutover.md must answer with tested parity or an intentional
 * free-pilot redirect — never a silent 404 — and public branding is
 * ContextForDev, never the internal repo name.
 */

const older: BlogPost = {
  slug: "older-post",
  title: "Older post",
  description: "The older story.",
  date: "2026-11-01",
  author: "ContextForDev",
  tags: ["fixtures"],
  draft: false,
  html: "<p>Older body</p>",
  readingMinutes: 2,
};

const newer: BlogPost = {
  slug: "fixture-post",
  title: "Q&A <test> & fixtures",
  description: "The fixture story.",
  date: "2026-11-08",
  author: "ContextForDev",
  tags: ["fixtures"],
  draft: false,
  html: "<h2>Fixture body</h2>",
  readingMinutes: 3,
};

const draft: BlogPost = {
  slug: "secret-draft",
  title: "Unfinished draft",
  description: "Not ready.",
  date: "2026-11-09",
  author: "ContextForDev",
  tags: [],
  draft: true,
  html: "<p>Draft body</p>",
  readingMinutes: 1,
};

/**
 * Shared mock collection. Tests may swap an entry for a hostile-input probe
 * before importing a route; beforeEach restores the baseline three.
 */
const posts: BlogPost[] = [older, newer, draft];

vi.mock("content-collections", () => ({ allPosts: posts }));

const ORIGINAL_ENV: Record<string, string | undefined> = {
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  SITE_URL: process.env.SITE_URL,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  vi.resetModules();
  posts.length = 0;
  posts.push(older, newer, draft);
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

describe("/robots.txt", () => {
  it("points crawlers at the sitemap and keeps private surfaces out", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://contextfor.dev";
    const { GET } = await import("@/app/robots.txt/route");

    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    const body = await res.text();

    expect(body).toContain("Sitemap: https://contextfor.dev/sitemap.xml");
    expect(body).toContain("Disallow: /api/");
    expect(body).toContain("Disallow: /workspace");
    expect(body).toContain("Disallow: /auth/");
    expect(body).not.toMatch(/vantage/i);
  });

  it("names answer-engine crawlers so public content stays citable", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://contextfor.dev";
    const { GET } = await import("@/app/robots.txt/route");
    const body = await (await GET()).text();

    for (const agent of [
      "GPTBot",
      "ClaudeBot",
      "PerplexityBot",
      "Google-Extended",
      "Applebot-Extended",
    ]) {
      // A crawler's policy is its own blank-line-separated paragraph: an
      // "Allow: /" anywhere else in the file must not satisfy this check
      // (the previous [\s\S]*? regex could cross paragraph boundaries).
      const paragraph = body
        .split("\n\n")
        .find((block) => block.startsWith(`User-agent: ${agent}\n`));
      expect(paragraph, `${agent} must have its own policy paragraph`).toBeDefined();
      expect(paragraph, `${agent} policy`).toContain("Allow: /");
      expect(paragraph, `${agent} policy`).toContain("Disallow: /api/");
    }
  });
});

describe("/sitemap.xml", () => {
  it("lists the public pages and published posts with absolute URLs", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://contextfor.dev";
    const { GET } = await import("@/app/sitemap.xml/route");

    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    const xml = await res.text();

    expect(xml).toContain("<urlset");
    expect(xml).toContain("<loc>https://contextfor.dev/</loc>");
    expect(xml).toContain("<loc>https://contextfor.dev/blog</loc>");
    expect(xml).toContain("<loc>https://contextfor.dev/pricing</loc>");
    expect(xml).toContain("<loc>https://contextfor.dev/blog/fixture-post</loc>");
    expect(xml).toContain("<loc>https://contextfor.dev/blog/older-post</loc>");
    expect(xml).toContain("<lastmod>2026-11-08</lastmod>");
  });

  it("keeps drafts, noindex pages and private surfaces out", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://contextfor.dev";
    const { GET } = await import("@/app/sitemap.xml/route");
    const xml = await (await GET()).text();

    expect(xml).not.toContain("secret-draft");
    expect(xml).not.toContain("/sign-in");
    expect(xml).not.toContain("/workspace");
    expect(xml).not.toContain("/api/");
  });

  it("URL-encodes the post slug as a path segment so hostile frontmatter cannot rewrite the loc URL", async () => {
    // post.slug is untrusted frontmatter: a raw "?"/space would inject a
    // query or break the <loc> (cubic review). Encode the segment before
    // the existing XML escaping.
    posts[1] = { ...newer, slug: "weird slug?x=1" };
    process.env.NEXT_PUBLIC_APP_URL = "https://contextfor.dev";
    const { GET } = await import("@/app/sitemap.xml/route");
    const xml = await (await GET()).text();

    expect(xml).toContain("<loc>https://contextfor.dev/blog/weird%20slug%3Fx%3D1</loc>");
    expect(xml).not.toContain("?x=1");
  });

  it("strips any path/query from the configured origin so every <loc> stays a clean absolute URL", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://contextfor.dev/promo?utm_a=1&b=2";
    const { GET } = await import("@/app/sitemap.xml/route");
    const xml = await (await GET()).text();

    expect(xml).toContain("<loc>https://contextfor.dev/</loc>");
    expect(xml).toContain("<loc>https://contextfor.dev/blog</loc>");
    // A configured origin with a query must never leak into a <loc> as a
    // string-suffix base (cubic review: absoluteUrl must never break).
    expect(xml).not.toContain("?utm_a=1");
    expect(xml).not.toContain("&b=");
    // Origin stripping must not mangle plain dates.
    expect(xml).toContain("<lastmod>2026-11-08</lastmod>");
  });
});

describe("/llms.txt", () => {
  it("serves a valid llms.txt summary for answer engines", async () => {
    const { GET } = await import("@/app/llms.txt/route");

    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    const body = await res.text();

    expect(body.startsWith("# ContextForDev")).toBe(true);
    expect(body).toMatch(/^> /m);
    expect(body).toMatch(/free pilot/i);
    expect(body).toMatch(/invite-only/i);
    expect(body).toMatch(/never posts/i);
    expect(body).not.toMatch(/vantage/i);
  });

  it("links only routes the candidate actually serves", async () => {
    const { GET } = await import("@/app/llms.txt/route");
    const body = await (await GET()).text();

    const served = new Set([
      "/",
      "/sign-in",
      "/pricing",
      "/blog",
      "/blog/fixture-post",
      "/blog/older-post",
      "/blog/rss.xml",
    ]);
    const linked = [...body.matchAll(/\]\((\S+?)\)/g)].map((m) => m[1]);
    expect(linked.length).toBeGreaterThan(0);
    for (const link of linked) {
      if (!link.startsWith("/")) {
        expect(link.startsWith("https://"), `llms.txt link must be https: ${link}`).toBe(true);
      }
      const path = link.startsWith("/") ? link : new URL(link).pathname;
      expect(served, `llms.txt links unserved path ${path}`).toContain(path);
    }
  });

  it("escapes Markdown link syntax and flattens newlines so every post stays one discoverable link", async () => {
    // Frontmatter is untrusted: a title with brackets/backslashes would
    // break the note's Markdown link, and a newline in title or description
    // would split one entry across lines (cubic review P2).
    posts[1] = {
      ...newer,
      title: "Weird \\ title [with] brackets",
      description: "Line one\nLine two",
    };
    process.env.NEXT_PUBLIC_APP_URL = "https://example.dev";
    const { GET } = await import("@/app/llms.txt/route");
    const body = await (await GET()).text();

    expect(body).toContain(
      "- [Weird \\\\ title \\[with\\] brackets](https://example.dev/blog/fixture-post): Line one Line two",
    );
  });
});

describe("/blog/rss.xml", () => {
  it("serves a well-formed RSS 2.0 feed of the published posts", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://example.dev";
    const { GET } = await import("@/app/blog/rss.xml/route");

    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/rss+xml");
    const body = await res.text();

    expect(body.startsWith("<?xml")).toBe(true);
    expect(body).toContain('<rss version="2.0"');
    expect(body.match(/<channel>/g)).toHaveLength(1);
    expect(body.match(/<item>/g)).toHaveLength(2);
    // Newest post first, RFC-822 dates, absolute permalink guids.
    expect(body).toContain("<pubDate>Sun, 08 Nov 2026 00:00:00 GMT</pubDate>");
    expect(body).toContain(
      "<guid isPermaLink=\"true\">https://example.dev/blog/fixture-post</guid>",
    );
    expect(body.indexOf("fixture-post")).toBeLessThan(body.indexOf("older-post"));
  });

  it("escapes XML in titles and hides drafts", async () => {
    const { GET } = await import("@/app/blog/rss.xml/route");
    const body = await (await GET()).text();

    expect(body).toContain("<title>Q&amp;A &lt;test&gt; &amp; fixtures</title>");
    expect(body).not.toContain("secret-draft");
    // Compiled post HTML rides inside CDATA, raw, not XML-escaped.
    expect(body).toContain(
      "<content:encoded><![CDATA[<h2>Fixture body</h2>]]></content:encoded>",
    );
    expect(body).not.toMatch(/vantage/i);
  });

  it("URL-encodes the post slug as a path segment so hostile frontmatter cannot rewrite the item URL", async () => {
    posts[1] = { ...newer, slug: "weird slug?x=1" };
    process.env.NEXT_PUBLIC_APP_URL = "https://example.dev";
    const { GET } = await import("@/app/blog/rss.xml/route");
    const body = await (await GET()).text();

    expect(body).toContain(
      '<guid isPermaLink="true">https://example.dev/blog/weird%20slug%3Fx%3D1</guid>',
    );
    expect(body).not.toContain("?x=1");
  });

  it("strips any path/query from the configured origin so links, guids and atom:link stay clean", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://example.dev/promo?utm_a=1&b=2";
    const { GET } = await import("@/app/blog/rss.xml/route");
    const body = await (await GET()).text();

    expect(body).toContain("<link>https://example.dev/blog</link>");
    expect(body).toContain(
      '<guid isPermaLink="true">https://example.dev/blog/fixture-post</guid>',
    );
    expect(body).toContain('<atom:link href="https://example.dev/blog/rss.xml"');
    // A configured origin with a query must never leak into a feed URL.
    expect(body).not.toContain("?utm_a=1");
    expect(body).not.toContain("&b=");
  });
});

describe("absolute canonical metadata", () => {
  it("pins the root layout metadataBase to the configured origin", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://example.dev";
    const { metadata } = await import("@/app/layout");
    expect(metadata.metadataBase).toBeInstanceOf(URL);
    expect((metadata.metadataBase as URL).href).toBe("https://example.dev/");
  });

  it("resolves /pricing and /blog canonicals to the same absolute URLs as sitemap, RSS and robots", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://example.dev";
    const { metadata: layout } = await import("@/app/layout");
    const { absoluteUrl } = await import("@/lib/site");
    const base = layout.metadataBase as URL;

    const pricing = await import("@/app/pricing/page");
    expect(new URL(String(pricing.metadata.alternates?.canonical), base).href).toBe(
      absoluteUrl("/pricing"),
    );

    const blog = await import("@/app/blog/page");
    expect(new URL(String(blog.metadata.alternates?.canonical), base).href).toBe(
      absoluteUrl("/blog"),
    );
    expect(new URL(blog.metadata.openGraph?.url ?? "", base).href).toBe(
      absoluteUrl("/blog"),
    );
  });

  it("stays importable, on the hosted origin, when the configured URL is unparseable", async () => {
    // Hermetic scenario (cubic review): clear every origin var first, or an
    // ambient NEXT_PUBLIC_* from the run environment would satisfy the
    // SITE_URL fallback and pin the test to a machine's env.
    delete process.env.SITE_URL;
    delete process.env.NEXT_PUBLIC_SITE_URL;
    delete process.env.NEXT_PUBLIC_APP_URL;
    process.env.SITE_URL = "https://ex ample";
    const { metadata } = await import("@/app/layout");
    expect(metadata.metadataBase).toBeInstanceOf(URL);
    expect((metadata.metadataBase as URL).href).toBe("https://contextfor.dev/");
  });
});

const SMOKE = process.env.SMOKE === "1";
let server: PreviewServer;

/**
 * Everything above calls handlers directly; nothing proves the new routes
 * survive the real Worker runtime (vinext's route collection over dotted
 * segments like robots.txt and handler-only pages). This boots the built
 * Worker in workerd via `vite preview` — the same lane as
 * test/parity-live.smoke.test.ts (`SMOKE=1`, after `pnpm build`).
 */
describe.skipIf(!SMOKE)(
  "live Worker probes for the ported cutover routes",
  { timeout: 120_000 },
  () => {
    beforeAll(async () => {
      server = await startPreviewServer();
    }, 90_000);

    afterAll(async () => {
      await server?.stop();
    });

    it("answers the legacy redirects with 302, never a silent 404", async () => {
      for (const [path, location] of [
        ["/auth/sign-up", "/sign-in"],
        ["/tour", "/#example"],
        ["/launch", "/"],
      ] as const) {
        const res = await server.fetch(path, { redirect: "manual" });
        expect(res.status, `${path} status`).toBe(302);
        expect(res.headers.get("location"), `${path} location`).toBe(location);
      }
    });

    it("serves the public pages and text surfaces", async () => {
      for (const [path, contentType] of [
        ["/", "text/html"],
        ["/sign-in", "text/html"],
        ["/pricing", "text/html"],
        ["/blog", "text/html"],
        ["/robots.txt", "text/plain"],
        ["/sitemap.xml", "application/xml"],
        ["/llms.txt", "text/plain"],
        ["/blog/rss.xml", "application/rss+xml"],
      ] as const) {
        const res = await server.fetch(path);
        expect(res.status, `${path} status`).toBe(200);
        expect(
          res.headers.get("content-type") ?? "",
          `${path} content-type`,
        ).toContain(contentType);
      }
    });

    it("serves sitemap and feed entries for the real published post", async () => {
      const sitemap = await server.fetch("/sitemap.xml");
      expect(await sitemap.text()).toContain("<loc>https://contextfor.dev/blog/client-zero</loc>");

      const feed = await server.fetch("/blog/rss.xml");
      const body = await feed.text();
      expect(body).toContain("<item>");
      expect(body).not.toMatch(/vantage/i);
    });
  },
);

describe("public site identity", () => {
  it("uses the hosted service name, not the internal repo name", async () => {
    const { SITE_NAME } = await import("@/lib/site");
    expect(SITE_NAME).toBe("ContextForDev");
  });

  it("resolves the site URL from SITE_URL, then NEXT_PUBLIC_SITE_URL, then NEXT_PUBLIC_APP_URL", async () => {
    const { siteUrl } = await import("@/lib/site");
    process.env.NEXT_PUBLIC_APP_URL = "https://app-url.example";
    process.env.NEXT_PUBLIC_SITE_URL = "https://public-site.example";
    process.env.SITE_URL = "https://site.example/";
    expect(siteUrl()).toBe("https://site.example");
    delete process.env.SITE_URL;
    expect(siteUrl()).toBe("https://public-site.example");
    delete process.env.NEXT_PUBLIC_SITE_URL;
    expect(siteUrl()).toBe("https://app-url.example");
    delete process.env.NEXT_PUBLIC_APP_URL;
    expect(siteUrl()).toBe("https://contextfor.dev");
  });

  it("skips unparseable URLs so the root layout can never 500 on a bad env var", async () => {
    // Hermetic scenario (cubic review): clear every origin var first, or an
    // ambient NEXT_PUBLIC_SITE_URL would surface in the second assertion.
    delete process.env.SITE_URL;
    delete process.env.NEXT_PUBLIC_SITE_URL;
    delete process.env.NEXT_PUBLIC_APP_URL;
    const { siteUrl } = await import("@/lib/site");
    process.env.NEXT_PUBLIC_APP_URL = "https://valid.example";
    process.env.SITE_URL = "https://ex ample";
    expect(siteUrl()).toBe("https://valid.example");
    process.env.SITE_URL = "not a url";
    delete process.env.NEXT_PUBLIC_APP_URL;
    expect(siteUrl()).toBe("https://contextfor.dev");
  });

  it("keeps only real http(s) web origins, dropping any path, query or credentials", async () => {
    // new URL() parses mailto:/ftp:/data: too, but only http(s) is a web
    // origin; and absoluteUrl() string-concatenates, so a configured origin
    // carrying a path or query would corrupt every sitemap, feed and llms
    // link built from it (cubic review: return the bare origin).
    const { siteUrl } = await import("@/lib/site");
    process.env.SITE_URL = "https://site.example/some/path?utm=1";
    expect(siteUrl()).toBe("https://site.example");
    process.env.SITE_URL = "mailto:support@contextfor.dev";
    process.env.NEXT_PUBLIC_SITE_URL = "https://public-site.example";
    expect(siteUrl()).toBe("https://public-site.example");
    process.env.NEXT_PUBLIC_SITE_URL = "ftp://files.example.test";
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example";
    expect(siteUrl()).toBe("https://app.example");
  });

  it("builds absolute URLs for feeds, sitemaps and llms.txt", async () => {
    const { absoluteUrl } = await import("@/lib/site");
    process.env.NEXT_PUBLIC_APP_URL = "https://example.dev";
    expect(absoluteUrl("/")).toBe("https://example.dev/");
    expect(absoluteUrl("/blog/rss.xml")).toBe("https://example.dev/blog/rss.xml");
    expect(absoluteUrl("blog")).toBe("https://example.dev/blog");
  });
});
