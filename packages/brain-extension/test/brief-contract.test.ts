import { describe, expect, it } from "vitest";
import {
  buildBrief,
  buildIllustrativeSample,
  COMMUNITIES,
  isSupportedEvidence,
  pickCommunity,
  stripProductMention,
  type Brief,
  type BriefInput,
} from "../src/lib/brief-contract";

function input(overrides: Partial<BriefInput> = {}): BriefInput {
  return {
    audience: "solo developers shipping dev tools",
    decision: "whether to adopt an AI-assisted GTM workflow",
    evidence: {
      url: "https://docs.example.com/limitations",
      excerpt: "The tool indexes public developer discussions and returns the top thread by relevance.",
      conditions: "Only when a public thread already exists.",
      limit: "Does not cover private communities or paywalled sources.",
    },
    ...overrides,
  };
}

describe("buildBrief: 1/1/1 cardinality", () => {
  it("returns exactly one question, one passage, one community", () => {
    const result = buildBrief(input());
    expect(result.kind).toBe("brief");
    const brief = result as Brief;

    expect(typeof brief.suggestedQuestion).toBe("string");
    expect(brief.suggestedQuestion.length).toBeGreaterThan(0);

    expect(Array.isArray(brief.supportingPassage)).toBe(false);
    expect(typeof brief.supportingPassage.text).toBe("string");
    expect(typeof brief.supportingPassage.source).toBe("string");
    expect(typeof brief.supportingPassage.conditions).toBe("string");
    expect(typeof brief.supportingPassage.limit).toBe("string");

    expect(Array.isArray(brief.community)).toBe(false);
    expect(typeof brief.community.name).toBe("string");
    expect(typeof brief.community.reason).toBe("string");
    expect(typeof brief.community.ruleCheck).toBe("string");
  });

  it("ties the question to the real audience, not a fabricated thread", () => {
    const brief = buildBrief(input()) as Brief;
    expect(brief.suggestedQuestion).toContain("solo developers");
    expect(brief.suggestedQuestion).not.toMatch(/https?:\/\//);
  });
});

describe("buildBrief: no-fit fallback", () => {
  it("missing audience returns one next test and no destination", () => {
    const result = buildBrief(input({ audience: "   " }));
    expect(result.kind).toBe("no-fit");
    if (result.kind === "no-fit") {
      expect(result.reason).toBe("missing-audience");
      expect(typeof result.nextTest).toBe("string");
      expect(result.nextTest.length).toBeGreaterThan(0);
    }
    expect(result).not.toHaveProperty("community");
    expect(result).not.toHaveProperty("suggestedQuestion");
  });

  it("unsupported evidence (blank excerpt) returns no destination", () => {
    const result = buildBrief(
      input({ evidence: { url: "https://x.example", excerpt: "   " } }),
    );
    expect(result.kind).toBe("no-fit");
    if (result.kind === "no-fit") {
      expect(result.reason).toBe("unsupported-evidence");
      expect(result.nextTest).toMatch(/URL/i);
    }
  });

  it("unsupported evidence (blank url) returns no destination", () => {
    const result = buildBrief(
      input({ evidence: { url: "", excerpt: "a real quoted claim" } }),
    );
    expect(result.kind).toBe("no-fit");
    if (result.kind === "no-fit") expect(result.reason).toBe("unsupported-evidence");
  });

  it("no eligible community returns one next test and no destination", () => {
    const result = buildBrief(
      input({
        communities: [
          { id: "opaque", name: "Opaque", rulesKnown: false, allowsAiText: false, reason: "unknown" },
        ],
      }),
    );
    expect(result.kind).toBe("no-fit");
    if (result.kind === "no-fit") {
      expect(result.reason).toBe("no-eligible-community");
      expect(result.nextTest).toMatch(/rules/i);
    }
    expect(result).not.toHaveProperty("community");
  });
});

describe("buildBrief: product-name removal", () => {
  it("strips the product name from the supporting passage", () => {
    const brief = buildBrief(
      input({
        productName: "Vantage",
        evidence: {
          url: "https://docs.example.com",
          excerpt: "Try Vantage today to find developers asking for your tool.",
        },
      }),
    ) as Brief;
    expect(brief.supportingPassage.text).not.toMatch(/Vantage/i);
  });

  it("strips the product link from the supporting passage", () => {
    const brief = buildBrief(
      input({
        productName: "Vantage",
        productUrl: "https://vantage.example",
        evidence: {
          url: "https://docs.example.com",
          excerpt: "Read https://vantage.example for the guide.",
        },
      }),
    ) as Brief;
    expect(brief.supportingPassage.text).not.toContain("vantage.example");
  });
});

describe("stripProductMention", () => {
  it("removes the name and collapses whitespace", () => {
    expect(stripProductMention("Try Vantage today", "Vantage")).toBe("Try today");
  });

  it("is a no-op when the name is absent", () => {
    expect(stripProductMention("Try the tool today", "Vantage")).toBe("Try the tool today");
  });
});

describe("isSupportedEvidence", () => {
  it("requires both a URL and a non-blank excerpt", () => {
    expect(isSupportedEvidence({ url: "https://x", excerpt: "quote" })).toBe(true);
    expect(isSupportedEvidence({ url: "", excerpt: "quote" })).toBe(false);
    expect(isSupportedEvidence({ url: "https://x", excerpt: "  " })).toBe(false);
  });
});

describe("pickCommunity", () => {
  it("returns the first community with known rules that allow AI text", () => {
    expect(pickCommunity(COMMUNITIES)?.id).toBe("dev-community");
  });

  it("returns undefined when none are eligible", () => {
    expect(pickCommunity([{ id: "x", name: "X", rulesKnown: false, allowsAiText: false, reason: "" }])).toBeUndefined();
  });
});

describe("buildIllustrativeSample", () => {
  it("is labeled illustrative and never mentions a product", () => {
    const sample = buildIllustrativeSample();
    expect(sample.kind).toBe("brief");
    expect(sample.illustrative).toBe(true);
    expect(JSON.stringify(sample)).not.toMatch(/Vantage/i);
  });
});
