import type { Metadata } from "next";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Home, * as HomePage from "@/app/page";
import { metadata } from "@/app/layout";

/** The landing page's own public metadata, read as optional so a missing export fails assertions, not module linking. */
const homeMetadata = (HomePage as unknown as { metadata?: Metadata }).metadata;

/** Read-only view of the Open Graph fields this page pins; the vinext type is assignment-shaped, so reading needs narrowing. */
const og = homeMetadata?.openGraph as
  | { type?: string; url?: string; title?: string; description?: string }
  | undefined;

const html = renderToStaticMarkup(createElement(Home));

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
  it("keeps checkout and paid entry points off the homepage (free pilot)", () => {
    expect(html).not.toMatch(
      /pricing|checkout|upgrade|subscribe|subscription|billing|portal|\$\d|per month|per year/i,
    );
    expect(html).not.toMatch(/href="\/(pricing|checkout|portal|billing|signup|sign-up)"/);
  });
});
