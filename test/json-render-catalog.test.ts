import { describe, expect, it } from "vitest";

import { workspaceCatalog } from "@/lib/ui/catalog";

const good = {
  root: "card",
  elements: {
    card: {
      type: "Card",
      props: { title: "Morning digest", tone: null },
      children: ["metric", "approval"],
    },
    metric: {
      type: "Metric",
      props: { label: "Ranked threads", value: "12", delta: "+3" },
      children: [],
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

describe("workspace catalog", () => {
  it("exposes exactly the lane vocabulary", () => {
    expect([...workspaceCatalog.componentNames].sort()).toEqual([
      "ApprovalCard",
      "ArtifactCard",
      "Card",
      "DataTable",
      "Metric",
    ]);
  });

  it("does not expose claim-receipt components to the model-emittable catalog", () => {
    expect([...workspaceCatalog.componentNames]).not.toContain("ClaimReceipt");
    expect([...workspaceCatalog.componentNames]).not.toContain("ClaimReceipts");
    expect(workspaceCatalog.prompt()).not.toContain("ClaimReceipt");
  });

  it("rejects a forged ClaimReceipt spec (render-ui cannot emit receipts)", () => {
    const forged = {
      root: "receipts",
      elements: {
        receipts: {
          type: "ClaimReceipts",
          props: { decision: "show_receipts", blocked: false },
          children: ["claim-0"],
        },
        "claim-0": {
          type: "ClaimReceipt",
          props: {
            claimId: "c1",
            claimText: "Acme CLI supports Windows 11",
            verdict: "supported",
            passageId: "p1",
            quote: "supports Windows 11",
            canonicalUrl: "https://docs.acme.dev/cli/platforms",
            reasons: [],
            narrowedText: null,
          },
          children: [],
        },
      },
    };
    expect(workspaceCatalog.validate(forged).success).toBe(false);
  });

  it("allows only the two gated actions", () => {
    expect([...workspaceCatalog.actionNames].sort()).toEqual(["approve", "deny"]);
  });

  it("accepts a tree built from catalog components", () => {
    expect(workspaceCatalog.validate(good).success).toBe(true);
  });

  it("rejects a component the catalog does not declare", () => {
    const result = workspaceCatalog.validate({
      root: "x",
      elements: {
        x: { type: "Script", props: { src: "https://evil.test/x.js" }, children: [] },
      },
    });
    expect(result.success).toBe(false);
  });

  it("tells the model what it may emit", () => {
    const prompt = workspaceCatalog.prompt();
    expect(prompt).toContain("ApprovalCard");
    expect(prompt).toContain("approve");
    expect(prompt).toContain("deny");
  });
});
