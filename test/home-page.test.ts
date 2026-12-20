import type { Metadata } from "next";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  mergeMetadataEntries,
  postProcessMetadata,
  renderMetadataToHtml,
  type MetadataMergeEntry,
} from "vinext/shims/metadata";
import Home, * as HomePage from "@/app/page";
import RootLayout, { metadata } from "@/app/layout";

/** The landing page's own public metadata, read as optional so a missing export fails assertions, not module linking. */
const homeMetadata = (HomePage as unknown as { metadata?: Metadata }).metadata;

/** Read-only view of the Open Graph fields this page pins; the vinext type is assignment-shaped, so reading needs narrowing. */
const og = homeMetadata?.openGraph as
  | { type?: string; url?: string; title?: string; description?: string }
  | undefined;

const html = renderToStaticMarkup(createElement(Home));

/** Free-pilot pins assert against the RootLayout-wrapped render: paid entry points added to the layout (nav, footer) must fail them too, not only page edits (#96 review P2). */
const htmlInRootLayout = renderToStaticMarkup(
  createElement(RootLayout, null, createElement(Home)),
);

/**
 * The app exports metadataBase as a URL instance, but the vendored Next type
 * is `string | URL`; narrow for reading. A plain https string resolves the
 * same way, so the pins accept either.
 */
function hrefOf(metadataBase: Metadata["metadataBase"]): string {
  return metadataBase instanceof URL ? metadataBase.href : String(metadataBase);
}

/**
 * The head tags vinext actually emits for "/": the same merge-and-render
 * pipeline the built Worker runs, imported from vinext's public shim so these
 * pins cover emitted output, not object shapes.
 */
function headFor(layoutMetadata: Metadata): string {
  // The vendored Next `Metadata` (what app modules export) and the pipeline's
  // internal Metadata are two declarations of the same shape; the shim's copy
  // narrows title to non-null, so this one cast bridges them.
  const entries = [
    { metadata: layoutMetadata },
    { metadata: homeMetadata ?? {} },
  ] as unknown as readonly MetadataMergeEntry[];
  return renderMetadataToHtml(
    postProcessMetadata(mergeMetadataEntries(entries)),
    "/",
  );
}

/**
 * Re-evaluates the root layout under controlled site-URL env. Its metadata
 * reads the env at module scope, so each call resets the module registry and
 * restores both keys afterwards.
 */
async function layoutMetadataWithEnv(
  env: Partial<Record<"SITE_URL" | "NEXT_PUBLIC_SITE_URL", string>>,
): Promise<Metadata> {
  const prior = {
    SITE_URL: process.env.SITE_URL,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  };
  delete process.env.SITE_URL;
  delete process.env.NEXT_PUBLIC_SITE_URL;
  Object.assign(process.env, env);
  try {
    vi.resetModules();
    return (await import("@/app/layout")).metadata;
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("ContextForDev homepage", () => {
  it("describes the offer without promising unverified coverage", () => {
    expect(html).toContain("Find developer conversations worth joining");
    expect(html).not.toMatch(/hourly|four lanes|morning digest/i);
    expect(metadata.title).toBe("ContextForDev");
    expect(metadata.description).toContain("original evidence");
  });
  it("links a labelled example to its original evidence", () => {
    expect(html).toMatch(/href="#example"[^>]*>See an example</);
    expect(html).toContain('id="example"');
    expect(html).toContain("Worked example, not a live scan");
    expect(html).toContain('href="https://github.com/facebook/react/issues/24502"');
    expect(html).toContain("Skip this conversation");
    expect(html).toContain("you decide whether to reply");
  });
  it("moves focus into the example when the in-page link is followed", () => {
    // The #example target must be programmatically focusable: following
    // "See an example" then moves keyboard and screen-reader focus into the
    // section instead of leaving it on the link the user just left.
    expect(html).toMatch(/<section[^>]*\bid="example"[^>]*\btabindex="-1"/);
  });
  it("publishes the hosted-service launch metadata for crawlers and link previews", () => {
    // Issue #96: the landing page owns canonical and Open Graph data for the
    // hosted offer, mirroring the /blog per-page pattern. Same wording as the
    // root metadata: no claim the launch candidate cannot demonstrate.
    expect(homeMetadata?.alternates?.canonical).toBe("/");
    expect(og?.type).toBe("website");
    expect(og?.url).toBe("/");
    expect(og?.title).toBe("ContextForDev");
    expect(og?.description).toContain("original evidence");
  });
  it("emits absolute canonical and og:url from the layout metadata base (#96 review P1)", async () => {
    // The page keeps relative "/" values (the /blog pattern); the root layout's
    // metadataBase must resolve them to the hosted origin so the built HTML
    // never ships crawler-breaking relative launch URLs. vinext renders the
    // root path in origin form ("https://contextfor.dev", no trailing slash)
    // under the default trailingSlash:false — an equivalent absolute URL; do
    // not "fix" that by flipping global trailingSlash, which changes routing.
    const byDefault = await layoutMetadataWithEnv({});
    expect(hrefOf(byDefault.metadataBase)).toBe("https://contextfor.dev/");
    const headHtml = headFor(byDefault);
    expect(headHtml).toContain('<link rel="canonical" href="https://contextfor.dev">');
    expect(headHtml).toContain('<meta property="og:url" content="https://contextfor.dev">');
  });
  it("repoints canonical and og:url when SITE_URL is configured", async () => {
    const staged = await layoutMetadataWithEnv({
      SITE_URL: "https://staging.contextfor.dev",
    });
    expect(hrefOf(staged.metadataBase)).toBe("https://staging.contextfor.dev/");
    const headHtml = headFor(staged);
    expect(headHtml).toContain(
      '<link rel="canonical" href="https://staging.contextfor.dev">',
    );
    expect(headHtml).toContain(
      '<meta property="og:url" content="https://staging.contextfor.dev">',
    );
  });
  it("accepts NEXT_PUBLIC_SITE_URL as the alias, with SITE_URL taking precedence", async () => {
    const viaAlias = await layoutMetadataWithEnv({
      NEXT_PUBLIC_SITE_URL: "https://alias.example.test",
    });
    expect(hrefOf(viaAlias.metadataBase)).toBe("https://alias.example.test/");
    const both = await layoutMetadataWithEnv({
      SITE_URL: "https://primary.example.test",
      NEXT_PUBLIC_SITE_URL: "https://alias.example.test",
    });
    expect(hrefOf(both.metadataBase)).toBe("https://primary.example.test/");
  });
  it("falls back to the production origin when a configured URL is invalid", async () => {
    // Env is a trust boundary: a malformed SITE_URL must not 500 every page
    // render, since a module-scope throw in the root layout breaks all routes.
    const fallback = await layoutMetadataWithEnv({ SITE_URL: "not a url" });
    expect(hrefOf(fallback.metadataBase)).toBe("https://contextfor.dev/");
  });
  it("rejects non-http(s) schemes like mailto: instead of shipping them as metadataBase", async () => {
    // `new URL` happily parses mailto:/ftp:/data:, but only http(s) is a web
    // origin: a mailto: metadataBase would emit nonsense canonical and
    // og:url on every route (cubic review: same trust boundary as above).
    const mailto = await layoutMetadataWithEnv({
      SITE_URL: "mailto:support@contextfor.dev",
    });
    expect(hrefOf(mailto.metadataBase)).toBe("https://contextfor.dev/");
    const nonHttpAlias = await layoutMetadataWithEnv({
      NEXT_PUBLIC_SITE_URL: "ftp://files.example.test",
    });
    expect(hrefOf(nonHttpAlias.metadataBase)).toBe("https://contextfor.dev/");
  });
  it("keeps checkout and paid entry points off the homepage and its root layout (free pilot)", () => {
    expect(htmlInRootLayout).not.toMatch(
      /pricing|checkout|upgrade|subscribe|subscription|billing|portal|\$\d|per month|per year/i,
    );
    expect(htmlInRootLayout).not.toMatch(/href="\/(pricing|checkout|portal|billing|signup|sign-up)"/);
  });
});
