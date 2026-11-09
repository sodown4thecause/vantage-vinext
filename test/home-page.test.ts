import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import Home from "@/app/page";
import { metadata } from "@/app/layout";

const html = renderToStaticMarkup(createElement(Home));

describe("landing page", () => {
  it("says what Vantage is, in the product frame's words", () => {
    expect(html).toContain("GTM workspace for dev tools");
    expect(html).toContain("already asking");
    expect(html).toContain("fit, intent, evidence, momentum, timing");
  });

  it("names all four lanes", () => {
    for (const lane of ["GTM", "SEO", "GEO", "Content"]) {
      expect(html, lane).toContain(`>${lane}<`);
    }
  });

  it("keeps the human in the loop", () => {
    expect(html).toContain("Agents draft");
    expect(html).toContain("never posts for you");
  });

  it("offers a way in and a way to read more", () => {
    expect(html).toContain('href="/sign-in"');
    expect(html).toContain('href="/blog"');
  });

  it("no longer ships the scaffold", () => {
    expect(html).not.toContain("/api/hello");
    expect(html.toLowerCase()).not.toContain("vinext");
    expect(html).not.toContain("deploy them to the edge");
  });

  it("titles the site as Vantage", () => {
    expect(metadata.title).toBe("Vantage");
    expect(metadata.description).toContain("GTM workspace for dev tools");
  });
});
