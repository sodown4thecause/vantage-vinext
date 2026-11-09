import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SpecView } from "@/components/spec-view";

const valid = {
  root: "card",
  elements: {
    card: {
      type: "Card",
      props: { title: "Morning digest", tone: null },
      children: ["approval"],
    },
    approval: {
      type: "ApprovalCard",
      props: {
        actionId: "a1",
        summary: "Email the digest to ada@example.com",
        risk: "Sends email",
      },
      children: [],
    },
  },
};

function render(spec: unknown): string {
  return renderToStaticMarkup(createElement(SpecView, { spec, onAction: () => {} }));
}

describe("SpecView", () => {
  it("renders a spec built from the catalog", () => {
    const html = render(valid);
    expect(html).toContain("Morning digest");
    expect(html).toContain("Email the digest to ada@example.com");
    expect(html).toContain("Sends email");
  });

  it("offers approve and deny on an approval card", () => {
    const html = render(valid);
    expect(html).toContain(">Approve<");
    expect(html).toContain(">Deny<");
    expect(html).toContain('type="button"');
  });

  it("fails closed when the spec names a component outside the catalog", () => {
    const html = render({
      root: "x",
      elements: { x: { type: "Script", props: { src: "https://evil.test/x.js" }, children: [] } },
    });
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("Morning digest");
  });

  it("renders nothing when there is no spec yet", () => {
    expect(render(null)).toBe("");
  });
});
