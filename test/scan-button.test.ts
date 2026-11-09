import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

describe("ScanButtonView", () => {
  it("shows the error alert after a failed start", async () => {
    const { ScanButtonView } = await import("@/app/workspace/scan-button");
    const html = renderToStaticMarkup(
      createElement(ScanButtonView, { state: "error", onStart: () => {} }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Could not start the scan");
    expect(html).toContain("Run first scan");
  });

  it("marks the button busy and disabled while sending", async () => {
    const { ScanButtonView } = await import("@/app/workspace/scan-button");
    const html = renderToStaticMarkup(
      createElement(ScanButtonView, { state: "sending", onStart: () => {} }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('disabled=""');
    expect(html).toContain("Starting…");
  });

  it("renders an enabled idle button", async () => {
    const { ScanButtonView } = await import("@/app/workspace/scan-button");
    const html = renderToStaticMarkup(
      createElement(ScanButtonView, { state: "idle", onStart: () => {} }),
    );
    expect(html).toContain('aria-busy="false"');
    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain('role="alert"');
  });
});
