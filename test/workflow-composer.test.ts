import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  nextComposerAction,
  WorkflowComposerView,
} from "@/app/workspace/composer";
import { WORKFLOWS } from "@/lib/workflows/catalog";

/** Presentational states for the three workflow chips (ScanButton conventions). */
describe("WorkflowComposerView", () => {
  it("renders the three workflow questions with Coming soon badges on unwired ones", () => {
    const html = renderToStaticMarkup(
      createElement(WorkflowComposerView, {
        workflows: WORKFLOWS,
        state: "idle",
        note: null,
        onStart: () => {},
      }),
    );
    // renderToStaticMarkup encodes the apostrophe (Who&#x27;s), so the pinned
    // fragments stay apostrophe-free.
    expect(html).toContain("asking for what I sell right now?");
    expect(html).toContain("Where do Google and ChatGPT send people instead of you?");
    expect(html).toContain("What should I publish this week?");
    expect(html.match(/Coming soon/g)?.length).toBe(2);
    expect(html).not.toContain('role="alert"');
  });

  it("marks the chips busy and disabled while starting", () => {
    const html = renderToStaticMarkup(
      createElement(WorkflowComposerView, {
        workflows: WORKFLOWS,
        state: "starting",
        note: null,
        onStart: () => {},
      }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('disabled=""');
    expect(html).toContain("Starting…");
  });

  it("shows the pending-specialist note inline", () => {
    const html = renderToStaticMarkup(
      createElement(WorkflowComposerView, {
        workflows: WORKFLOWS,
        state: "idle",
        note: "Not wired yet — this will check where search sends your buyers.",
        onStart: () => {},
      }),
    );
    expect(html).toContain("Not wired yet — this will check where search sends your buyers.");
  });

  it("shows the error alert after a failed start", () => {
    const html = renderToStaticMarkup(
      createElement(WorkflowComposerView, {
        workflows: WORKFLOWS,
        state: "error",
        note: null,
        onStart: () => {},
      }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Could not start the workflow");
  });
});

/** The pure decision the fetch half makes after the route answers. */
describe("nextComposerAction", () => {
  it("reloads on a dispatched workflow so the scan section shows progress", () => {
    expect(
      nextComposerAction({
        ok: true,
        workflow: "gtm",
        outcome: "dispatched",
        action: "first-scan",
        scan: { status: "queued" },
      }),
    ).toEqual({ kind: "reload" });
  });

  it("shows the note on a pending specialist instead of reloading", () => {
    expect(
      nextComposerAction({
        ok: true,
        workflow: "visibility",
        outcome: "pending_specialist",
        note: "Coming soon.",
      }),
    ).toEqual({ kind: "note", note: "Coming soon." });
  });
});
