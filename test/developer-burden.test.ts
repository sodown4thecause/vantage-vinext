import { describe, expect, it, vi } from "vitest";

import type { DecideFn, DecisionAnswer } from "@/lib/ai/decision";
import {
  BURDEN_DIMENSIONS,
  DEVELOPER_BURDEN_RUBRIC,
  DEVELOPER_BURDEN_RUBRIC_VERSION,
  LOW_EFFORT_FAILURE_PATTERNS,
  MAX_DEVELOPER_BURDEN_DRAFT_CHARS,
  MAX_DEVELOPER_BURDEN_EVIDENCE_CHARS,
  assessDeveloperBurden,
  buildDeveloperBurdenQuestions,
} from "@/lib/verification/developer-burden";

describe("developer burden rubric metadata", () => {
  it("preserves purpose, attribution, licence and changes exactly", () => {
    expect(DEVELOPER_BURDEN_RUBRIC.purpose).toBe(
      "Private diagnostic adaptation for Vantage, not the study annotations or a measure of actual authorship.",
    );
    expect(DEVELOPER_BURDEN_RUBRIC.attribution).toEqual({
      authors: ["Baltes, Sebastian", "Cheong, Marc", "Treude, Christoph"],
      title:
        "\"An Endless Stream of AI Slop\": How Developers Discuss the Burden of AI-Assisted Software Development (Supplementary Material)",
      source: "https://doi.org/10.5281/zenodo.20633643",
      licence: "https://creativecommons.org/licenses/by/4.0/",
      changes:
        "Selected five v10 codes and adapted the questions for technical-reply review; no posts, examples or labels included.",
    });
    expect(DEVELOPER_BURDEN_RUBRIC.assessment).toBe(
      "Choose one relevant dimension with short supporting evidence, none, or unknown. Do not add up these checks as if all have the same polarity or infer AI authorship.",
    );
  });

  it("defines the five dimensions with exact source codes and adapted checks", () => {
    expect(DEVELOPER_BURDEN_RUBRIC.dimensions).toEqual([
      {
        sourceCode: "producer-comprehension-gap",
        adaptedCheck: "Can the recipient evaluate why the proposed change would work?",
      },
      {
        sourceCode: "trust-erosion-in-collaboration",
        adaptedCheck: "Would the evidence make independent review harder or less reliable?",
      },
      {
        sourceCode: "reviewer-burden",
        adaptedCheck: "Does this push avoidable verification work onto the reader?",
      },
      {
        sourceCode: "developer-accountability",
        adaptedCheck: "Are scope, risk and uncertainty owned explicitly?",
      },
      {
        sourceCode: "knowledge-ecosystem-degradation",
        adaptedCheck: "Does the advice repeat stale or unsupported information?",
      },
    ]);
    expect(BURDEN_DIMENSIONS).toEqual([
      "producer-comprehension-gap",
      "trust-erosion-in-collaboration",
      "reviewer-burden",
      "developer-accountability",
      "knowledge-ecosystem-degradation",
      "none",
      "unknown",
    ]);
  });
});

describe("assessDeveloperBurden", () => {
  const choice = (selected: string, probabilities?: Record<string, number>): DecisionAnswer => ({
    type: "choice",
    choice: selected,
    ...(probabilities ? { probabilities } : {}),
  });

  it("asks one choice question with all seven criteria using exact adapted checks", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: {
        dimension: choice("reviewer-burden", { "reviewer-burden": 0.72 }),
      },
    }));

    await assessDeveloperBurden({
      draft: "  This change adds a helper and some tests.  ",
      evidence: "  claimed by the draft  ",
      decide,
    });

    expect(decide).toHaveBeenCalledTimes(1);
    const call = decide.mock.calls[0][0];
    expect(Object.keys(call.questions)).toEqual(["dimension"]);
    const question = call.questions.dimension;
    expect(question.type).toBe("choice");
    if (question.type !== "choice") throw new Error("expected a choice question");
    expect(Object.keys(question.criteria ?? {}).sort()).toEqual([...BURDEN_DIMENSIONS].sort());
    for (const dimension of DEVELOPER_BURDEN_RUBRIC.dimensions) {
      expect(question.criteria?.[dimension.sourceCode]).toBe(dimension.adaptedCheck);
    }
    expect(call.state).toEqual({
      draft: "This change adds a helper and some tests.",
      evidence: "claimed by the draft",
      rubricVersion: DEVELOPER_BURDEN_RUBRIC_VERSION,
    });
  });

  it("maps dimension, confidence, probabilities, bounded evidence and rationale without authorship fields", async () => {
    const probabilities = {
      "producer-comprehension-gap": 0.1,
      "trust-erosion-in-collaboration": 0.05,
      "reviewer-burden": 0.72,
      "developer-accountability": 0.08,
      "knowledge-ecosystem-degradation": 0.05,
      none: 0,
      unknown: 0,
    };
    const decide = vi.fn<DecideFn>(async () => ({
      answers: { dimension: choice("reviewer-burden", probabilities) },
    }));

    const result = await assessDeveloperBurden({
      draft: "A draft that pushes verification onto the reader.",
      evidence: "  ".padEnd(400, "x"),
      decide,
    });

    expect(result.dimension).toBe("reviewer-burden");
    expect(result.confidence).toBe(0.72);
    expect(result.probabilities).toEqual(probabilities);
    expect(result.evidence).toHaveLength(MAX_DEVELOPER_BURDEN_EVIDENCE_CHARS);
    expect(result.rubricVersion).toBe(DEVELOPER_BURDEN_RUBRIC_VERSION);
    expect(result.rationale).toContain("reviewer-burden");
    expect(result.rationale).toContain(
      "Does this push avoidable verification work onto the reader?",
    );
    expect(result.rationale).toContain("0.720");
    expect(Object.keys(result)).not.toContain("authorship");
    expect(result).not.toHaveProperty("authorship");
  });

  it("drops probability keys outside the seven rubric dimensions", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: {
        dimension: choice("reviewer-burden", {
          "reviewer-burden": 0.7,
          authorship: 0.9,
          "made-up": 0.1,
        }),
      },
    }));

    const result = await assessDeveloperBurden({ draft: "A draft.", decide });

    expect(result.dimension).toBe("reviewer-burden");
    expect(result.confidence).toBe(0.7);
    expect(Object.keys(result.probabilities)).toEqual(["reviewer-burden"]);
    expect(result.probabilities).not.toHaveProperty("authorship");
    expect(result.probabilities).not.toHaveProperty("made-up");
  });

  it("supports none and unknown choices and missing probabilities safely", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: { dimension: choice("unknown") },
    }));
    const unknown = await assessDeveloperBurden({ draft: "Short draft.", decide });
    expect(unknown.dimension).toBe("unknown");
    expect(unknown.confidence).toBe(0);
    expect(unknown.probabilities).toEqual({});
    expect(unknown.evidence).toBeNull();

    const decideNone = vi.fn<DecideFn>(async () => ({
      answers: { dimension: choice("none", { none: 0.9 }) },
    }));
    const none = await assessDeveloperBurden({ draft: "Short draft.", decide: decideNone });
    expect(none.dimension).toBe("none");
    expect(none.confidence).toBe(0.9);
    expect(none.rationale).toContain("none");
  });

  it("fails safely on refusal, missing answer, invalid choice and provider errors", async () => {
    const decideFns: DecideFn[] = [
      async () => ({ answers: { dimension: { type: "refusal" } } }),
      async () => ({ answers: {} }),
      async () => ({ answers: { dimension: choice("made-up") } }),
      async () => ({ answers: { dimension: { type: "boolean", probability: 0.5 } } }),
      async () => {
        throw new Error("provider body secret");
      },
    ];
    for (const decide of decideFns) {
      await expect(
        assessDeveloperBurden({ draft: "A draft.", decide }),
      ).rejects.toThrow("Developer burden assessment failed; no dimension was produced.");
    }
    try {
      await assessDeveloperBurden({
        draft: "A draft.",
        decide: async () => {
          throw new Error("provider body secret");
        },
      });
    } catch (error) {
      expect(String(error)).not.toContain("provider body secret");
    }
  });

  it("trims and bounds draft and evidence inputs", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: { dimension: choice("none") },
    }));

    await expect(
      assessDeveloperBurden({ draft: "   \n\t ", decide }),
    ).rejects.toThrow("Draft is required.");
    expect(decide).not.toHaveBeenCalled();

    const oversized = `  ${"a".repeat(MAX_DEVELOPER_BURDEN_DRAFT_CHARS + 500)}  `;
    await assessDeveloperBurden({
      draft: oversized,
      evidence: `${"e".repeat(MAX_DEVELOPER_BURDEN_EVIDENCE_CHARS + 100)}`,
      decide,
    });
    const state = decide.mock.calls[0][0].state as { draft: string; evidence: string };
    expect(state.draft).toHaveLength(MAX_DEVELOPER_BURDEN_DRAFT_CHARS);
    expect(state.evidence).toHaveLength(MAX_DEVELOPER_BURDEN_EVIDENCE_CHARS);
  });

  it("builds all seven criteria plus none and unknown", () => {
    const questions = buildDeveloperBurdenQuestions();
    const question = questions.dimension;
    if (question.type !== "choice") throw new Error("expected a choice question");
    const criteria = question.criteria ?? {};
    expect(Object.keys(criteria).sort()).toEqual([...BURDEN_DIMENSIONS].sort());
    expect(typeof criteria.none).toBe("string");
    expect(typeof criteria.unknown).toBe("string");
  });

  it("maps the six low-effort reply failure patterns to existing diagnostic dimensions", () => {
    const validSourceCodes = new Set(
      DEVELOPER_BURDEN_RUBRIC.dimensions.map((dimension) => dimension.sourceCode),
    );
    expect(LOW_EFFORT_FAILURE_PATTERNS).toHaveLength(6);
    expect(LOW_EFFORT_FAILURE_PATTERNS.map((pattern) => pattern.id)).toEqual([
      "plausible-but-unsupported",
      "extra-recipient-work",
      "repeats-existing-answer",
      "outdated-recommendation",
      "disguised-promotion",
      "generic-without-constraints",
    ]);
    for (const pattern of LOW_EFFORT_FAILURE_PATTERNS) {
      expect(validSourceCodes.has(pattern.sourceCode)).toBe(true);
      expect(pattern.description.length).toBeGreaterThan(10);
    }
  });
});
