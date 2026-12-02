import { describe, expect, it } from "vitest";
import { copyText, ILLUSTRATIVE_LABEL } from "../src/lib/copy";
import { buildBrief, buildIllustrativeSample, type Brief } from "../src/lib/brief-contract";

describe("copyText", () => {
  it("preserves the illustrative label on copy", () => {
    const text = copyText(buildIllustrativeSample());
    expect(text).toContain(ILLUSTRATIVE_LABEL);
  });

  it("includes the full 1/1/1 brief", () => {
    const text = copyText(buildIllustrativeSample());
    expect(text).toContain("Question:");
    expect(text).toContain("Evidence:");
    expect(text).toContain("Community:");
  });

  it("omits the illustrative label for a real brief", () => {
    const brief = buildBrief({
      audience: "solo devs",
      evidence: { url: "https://x.example", excerpt: "a quoted claim" },
    }) as Brief;
    const text = copyText(brief);
    expect(text).not.toContain(ILLUSTRATIVE_LABEL);
  });
});
