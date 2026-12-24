import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LearningPanelView } from "@/app/workspace/learning-panel";
import type { SkillVersion } from "@/lib/learning/types";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

function proposal(overrides: Partial<SkillVersion> = {}): SkillVersion {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    workspaceId: WORKSPACE_ID,
    community: "hacker-news",
    version: 1,
    parentVersionId: null,
    kind: "fix",
    diff: "SKILL-DIFF-SENTINEL",
    exemplarIds: ["EXEMPLAR-EVIDENCE-SENTINEL"],
    rationale: "RATIONALE-SENTINEL",
    status: "proposed",
    createdAt: "2026-12-24T10:00:00.000Z",
    decidedAt: null,
    actor: null,
    promotedAt: null,
    promotedBy: null,
    evalRunId: null,
    rolledBackAt: null,
    rolledBackBy: null,
    ...overrides,
  };
}

function render(overrides: Partial<Parameters<typeof LearningPanelView>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(LearningPanelView, {
      proposals: [],
      status: "ready",
      error: null,
      busy: null,
      onApprove: () => {},
      onReject: () => {},
      onPromote: () => {},
      onRollback: () => {},
      ...overrides,
    }),
  );
}

describe("LearningPanelView", () => {
  it("shows proposed diffs with Approve/Reject and never raw exemplar evidence", () => {
    const html = render({ proposals: [proposal()] });
    expect(html).toContain("Reviewed learning");
    expect(html).toContain("hacker-news");
    expect(html).toContain("v1");
    expect(html).toContain("fix");
    expect(html).toContain("proposed");
    expect(html).toContain("SKILL-DIFF-SENTINEL");
    expect(html).toContain("RATIONALE-SENTINEL");
    expect(html).toContain("Approve");
    expect(html).toContain("Reject");
    expect(html).not.toContain("Promote");
    expect(html).not.toContain("Rollback");
    expect(html).not.toContain("EXEMPLAR-EVIDENCE-SENTINEL");
  });

  it("offers Promote only for approved proposals", () => {
    const html = render({ proposals: [proposal({ status: "approved" })] });
    expect(html).toContain("Promote");
    expect(html).not.toContain(">Approve<");
    expect(html).not.toContain(">Reject<");
    expect(html).not.toContain("Rollback");
  });

  it("offers a Rollback control per community with an active promoted rule", () => {
    const html = render({
      proposals: [
        proposal({ status: "promoted", version: 2, community: "hacker-news" }),
        proposal({
          id: "22222222-2222-4222-8222-222222222222",
          status: "promoted",
          version: 3,
          community: "reddit",
        }),
      ],
    });
    expect(html).toContain("Active rules");
    expect(html).toContain("hacker-news · v2");
    expect(html).toContain("reddit · v3");
    expect(html).toContain('aria-label="Rollback active rule for hacker-news"');
    expect(html).toContain('aria-label="Rollback active rule for reddit"');
    expect(html).not.toContain(">Approve<");
    expect(html).not.toContain(">Promote<");
  });

  it("handles loading, empty and error states accessibly", () => {
    const loading = render({ status: "loading" });
    expect(loading).toContain('role="status"');
    expect(loading).toContain("Loading learning proposals");
    expect(loading).not.toContain("No skill proposals yet");

    const empty = render({ status: "ready" });
    expect(empty).toContain("No skill proposals yet.");

    const failed = render({
      proposals: [proposal()],
      error: "Could not load learning proposals.",
      busy: "approve:11111111-1111-4111-8111-111111111111",
    });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Could not load learning proposals.");
    expect(failed).toContain('aria-busy="true"');
    expect(failed).toContain('disabled=""');
  });
});
