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
      "ClaimReceipt",
      "ClaimReceipts",
      "DataTable",
      "Metric",
    ]);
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
