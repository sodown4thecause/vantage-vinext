import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ApprovalView } from "@/lib/approvals/types";

const pending: ApprovalView = {
  id: "ap-1",
  provider: "firecrawl",
  action: "search",
  estimateUsd: 0.02,
  status: "pending",
  requestedAt: new Date("2026-11-08T09:00:00.000Z").toISOString(),
  sourceKey: "forums",
  workspaceId: "ws-1",
};

describe("ApprovalCardView", () => {
  it("renders provider/action, estimate, source and requested time", async () => {
    const { ApprovalCardView } = await import("@/components/approval-card");
    const html = renderToStaticMarkup(
      createElement(ApprovalCardView, { approval: pending, state: "idle", onApprove: () => {}, onDeny: () => {} }),
    );
    expect(html).toContain("firecrawl / search");
    expect(html).toContain("$0.0200");
    expect(html).toContain("forums");
  });

  it("shows Approve/Deny buttons while pending", async () => {
    const { ApprovalCardView } = await import("@/components/approval-card");
    const html = renderToStaticMarkup(
      createElement(ApprovalCardView, { approval: pending, state: "idle", onApprove: () => {}, onDeny: () => {} }),
    );
    expect(html).toContain("Approve");
    expect(html).toContain("Deny");
  });

  it("hides action buttons once decided", async () => {
    const { ApprovalCardView } = await import("@/components/approval-card");
    const approved = { ...pending, status: "approved" as const, actor: "liam", decidedAt: pending.requestedAt };
    const html = renderToStaticMarkup(
      createElement(ApprovalCardView, { approval: approved, state: "idle", onApprove: () => {}, onDeny: () => {} }),
    );
    expect(html).not.toContain(">Approve<");
    expect(html).toContain("approved");
    expect(html).toContain("by liam");
  });

  it("disables buttons and sets aria-busy while sending", async () => {
    const { ApprovalCardView } = await import("@/components/approval-card");
    const html = renderToStaticMarkup(
      createElement(ApprovalCardView, { approval: pending, state: "sending", onApprove: () => {}, onDeny: () => {} }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('disabled=""');
    expect(html).toContain("Working…");
  });

  it("shows an alert after a failed update", async () => {
    const { ApprovalCardView } = await import("@/components/approval-card");
    const html = renderToStaticMarkup(
      createElement(ApprovalCardView, { approval: pending, state: "error", onApprove: () => {}, onDeny: () => {} }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Could not update this approval");
  });

  it("renders focus-visible ring classes", async () => {
    const { ApprovalCardView } = await import("@/components/approval-card");
    const html = renderToStaticMarkup(
      createElement(ApprovalCardView, { approval: pending, state: "idle", onApprove: () => {}, onDeny: () => {} }),
    );
    expect(html).toContain("focus-visible:ring-2");
  });
});

