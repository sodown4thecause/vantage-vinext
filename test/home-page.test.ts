import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Home from "@/app/page";
import { metadata } from "@/app/layout";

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
});
