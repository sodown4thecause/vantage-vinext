import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import BlogIndex from "@/app/blog/page";
import Home from "@/app/page";
import { SiteHeader } from "@/components/site-header";

/** WCAG relative luminance for a #rrggbb colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const header = renderToStaticMarkup(createElement(SiteHeader));

describe("site header", () => {
  it("links home, to the notes and to sign-in", () => {
    expect(header).toContain('href="/"');
    expect(header).toContain('href="/blog"');
    expect(header).toContain('href="/sign-in"');
  });

  it("exposes exactly one labelled primary navigation", () => {
    expect(header.match(/aria-label="Primary"/g)).toHaveLength(1);
    expect(header.match(/<nav/g)).toHaveLength(1);
  });

  it("appears on the blog index", () => {
    expect(renderToStaticMarkup(createElement(BlogIndex))).toContain('aria-label="Primary"');
  });

  it("appears on the landing page", () => {
    expect(renderToStaticMarkup(createElement(Home))).toContain('aria-label="Primary"');
  });
});

describe("accent text contrast on the dark page background", () => {
  const PAGE_BACKGROUND = "#08090b";

  it("orange-400 clears AA for normal-size text", () => {
    expect(contrast("#fb923c", PAGE_BACKGROUND)).toBeGreaterThanOrEqual(4.5);
  });

  it("every public page uses the dark surface and the bright accent", () => {
    for (const [name, html] of [
      ["home", renderToStaticMarkup(createElement(Home))],
      ["blog", renderToStaticMarkup(createElement(BlogIndex))],
    ] as const) {
      expect(html, name).toContain("bg-[#08090b]");
      expect(html, name).toContain("text-orange-400");
      expect(html, name).not.toContain("text-orange-700");
    }
  });
});
