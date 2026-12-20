import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import Home from "@/app/page";
import RootLayout, { metadata, viewport } from "@/app/layout";
import { BrandLogo, BrandMark } from "@/components/brand-logo";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";

const homeHtml = renderToStaticMarkup(createElement(RootLayout, null, createElement(Home)));

describe("ContextForDev brand", () => {
  it("renders the geometric mark and ContextForDev wordmark as one logo link", () => {
    const logo = renderToStaticMarkup(createElement(BrandLogo));
    expect(logo).toContain("<svg");
    expect(logo).toContain("ContextForDev");
    expect(logo).toContain('href="/"');
    expect(logo).toContain('aria-label="ContextForDev home"');
  });

  it("marks the decorative brand mark as presentation only", () => {
    const mark = renderToStaticMarkup(createElement(BrandMark));
    expect(mark).toContain('aria-hidden="true"');
    expect(mark).toContain("<svg");
  });

  it("keeps the primary header nav single and labelled, with the logo home link", () => {
    const header = renderToStaticMarkup(createElement(SiteHeader));
    expect(header.match(/aria-label="Primary"/g)).toHaveLength(1);
    expect(header.match(/<nav/g)).toHaveLength(1);
    expect(header).toContain('aria-label="ContextForDev home"');
    expect(header).toContain('href="/blog"');
    expect(header).toContain('href="/sign-in"');
  });

  it("ships favicon and social-preview metadata plus a dark browser theme", () => {
    expect(JSON.stringify(metadata.icons)).toContain("/favicon.svg");
    expect(JSON.stringify(metadata.openGraph)).toContain("/og-image.png");
    expect(metadata.twitter).toMatchObject({ card: "summary_large_image" });
    expect(viewport.themeColor).toBe("#08090b");
    expect(viewport.colorScheme).toBe("dark");
  });

  it("keeps the OG logo tile visible by leaving its inner border unfilled", () => {
    const svg = readFileSync("public/og-image.svg", "utf8");
    expect(svg).toContain(
      '<rect x="1.9" y="1.9" width="52.2" height="52.2" rx="15.1" fill="none" stroke="#fff" stroke-opacity=".22"/>',
    );
  });
});

describe("polished dark landing page", () => {
  it("renders nav, product preview, features, process, example, FAQ, CTA and footer", () => {
    expect(homeHtml).toContain("bg-[#08090b]");
    expect(homeHtml).toContain('aria-label="Primary"');
    for (const id of ["features", "how-it-works", "example", "faq"]) {
      expect(homeHtml, id).toContain(`id="${id}"`);
    }
    expect(homeHtml).toContain("Product preview");
    expect(homeHtml).toContain("Frequently asked questions");
    expect(homeHtml).toContain("<footer");
    expect(homeHtml).toContain('aria-label="ContextForDev home"');
  });

  it("only links real public destinations from the landing page", () => {
    expect(homeHtml).not.toContain('href="/pricing"');
    expect(homeHtml).not.toContain('href="/signup"');
    expect(homeHtml).not.toContain('href="/sign-up"');
    expect(homeHtml).toContain('href="/sign-in"');
    expect(homeHtml).toContain('href="/blog"');
  });
});

describe("site footer", () => {
  it("carries the logo, product links and an accessible footer nav", () => {
    const footer = renderToStaticMarkup(createElement(SiteFooter));
    expect(footer).toContain('aria-label="ContextForDev home"');
    expect(footer).toContain('aria-label="Footer"');
    expect(footer).toContain('href="/blog"');
    expect(footer).toContain('href="/sign-in"');
    expect(footer).toContain("ContextForDev");
  });
});
