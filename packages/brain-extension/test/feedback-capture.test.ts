import { describe, expect, it } from "vitest";
import {
  captureEditDiff,
  editDiffLabel,
  isSkipReason,
  isUnexplainedDiscard,
  parseSkipReason,
  shadowGateCheck,
  SkipReason,
} from "../src/lib/feedback-capture";
import { buildIllustrativeSample, buildBrief, type Brief } from "../src/lib/brief-contract";

describe("SkipReason closed enum", () => {
  it("has exactly four values, no more", () => {
    expect(Object.values(SkipReason).sort()).toEqual([
      "already-answered",
      "insufficient-evidence",
      "no-concrete-opening",
      "nothing-new-from-this-founder",
    ]);
  });

  it("recognizes only the four closed values", () => {
    expect(isSkipReason("already-answered")).toBe(true);
    expect(isSkipReason("no-concrete-opening")).toBe(true);
    expect(isSkipReason("nothing-new-from-this-founder")).toBe(true);
    expect(isSkipReason("insufficient-evidence")).toBe(true);
    expect(isSkipReason("made-up")).toBe(false);
    expect(isSkipReason(undefined)).toBe(false);
  });

  it("parses a valid value and rejects unknown ones", () => {
    expect(parseSkipReason("no-concrete-opening")).toBe(SkipReason.NoConcreteOpening);
    expect(parseSkipReason("nope")).toBeUndefined();
  });
});

describe("captureEditDiff", () => {
  it("captures before/after plus an optional one-line why", () => {
    expect(captureEditDiff("before text", "after text", "founder narrowed the audience")).toEqual({
      before: "before text",
      after: "after text",
      why: "founder narrowed the audience",
    });
  });

  it("leaves an unexplained discard unlabeled", () => {
    const diff = captureEditDiff("before text", "after text");
    expect(diff).toEqual({ before: "before text", after: "after text" });
    expect(diff).not.toHaveProperty("why");
    expect(isUnexplainedDiscard(diff)).toBe(true);
    expect(editDiffLabel(diff)).toBeUndefined();
  });

  it("treats a blank why as absent", () => {
    const diff = captureEditDiff("before", "after", "   ");
    expect(diff).not.toHaveProperty("why");
    expect(isUnexplainedDiscard(diff)).toBe(true);
  });

  it("does not flag a no-op edit as an unexplained discard", () => {
    expect(isUnexplainedDiscard(captureEditDiff("same", "same"))).toBe(false);
  });

  it("does not flag an explained edit as unexplained", () => {
    const diff = captureEditDiff("before", "after", "the passage was off-topic");
    expect(isUnexplainedDiscard(diff)).toBe(false);
    expect(editDiffLabel(diff)).toBe("the passage was off-topic");
  });
});

describe("shadowGateCheck (zero UI clutter)", () => {
  it("passes a structurally valid brief with no product mention", () => {
    const brief = buildBrief({
      audience: "solo developers",
      evidence: { url: "https://x.example", excerpt: "a quoted claim" },
      productName: "Vantage",
    }) as Brief;
    const gate = shadowGateCheck(brief, "Vantage");
    expect(gate).toEqual({ passed: true, failures: [] });
  });

  it("runs in a plain Node environment (no DOM access)", () => {
    const sample = buildIllustrativeSample();
    const gate = shadowGateCheck(sample, "Vantage");
    expect(gate.passed).toBe(true);
  });

  it("fails when the passage is missing", () => {
    const brief = buildIllustrativeSample();
    const broken = { ...brief, supportingPassage: { ...brief.supportingPassage, text: " " } };
    const gate = shadowGateCheck(broken);
    expect(gate.passed).toBe(false);
    expect(gate.failures).toContain("missing-passage");
  });

  it("flags a product mention left in the output", () => {
    const brief = buildIllustrativeSample();
    const leaked = {
      ...brief,
      suggestedQuestion: "Try Vantage today — " + brief.suggestedQuestion,
    };
    const gate = shadowGateCheck(leaked, "Vantage");
    expect(gate.passed).toBe(false);
    expect(gate.failures).toContain("product-mention");
  });
});
