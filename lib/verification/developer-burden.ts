import {
  decideQuestions,
  resolveDecisionModelId,
  type DecideFn,
  type DecisionAnswer,
  type DecisionQuestions,
} from "@/lib/ai/decision";

/**
 * Private diagnostic adaptation of five v10 developer-burden codes from the
 * cited study's supplementary material. Diagnostic only: never an authorship
 * detector, never summed across dimensions (the checks do not share one
 * polarity), and evidence must be grounded in the supplied draft/citation.
 */

export const DEVELOPER_BURDEN_RUBRIC_VERSION = "developer-burden/v10-adapted-1.0.0";
export const MAX_DEVELOPER_BURDEN_DRAFT_CHARS = 20_000;
export const MAX_DEVELOPER_BURDEN_EVIDENCE_CHARS = 300;
export const DEVELOPER_BURDEN_ERROR =
  "Developer burden assessment failed; no dimension was produced.";

export const DEVELOPER_BURDEN_RUBRIC = {
  purpose:
    "Private diagnostic adaptation for Vantage, not the study annotations or a measure of actual authorship.",
  attribution: {
    authors: ["Baltes, Sebastian", "Cheong, Marc", "Treude, Christoph"],
    title:
      "\"An Endless Stream of AI Slop\": How Developers Discuss the Burden of AI-Assisted Software Development (Supplementary Material)",
    source: "https://doi.org/10.5281/zenodo.20633643",
    licence: "https://creativecommons.org/licenses/by/4.0/",
    changes:
      "Selected five v10 codes and adapted the questions for technical-reply review; no posts, examples or labels included.",
  },
  dimensions: [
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
  ],
  assessment:
    "Choose one relevant dimension with short supporting evidence, none, or unknown. Do not add up these checks as if all have the same polarity or infer AI authorship.",
} as const;

export const BURDEN_DIMENSIONS = [
  "producer-comprehension-gap",
  "trust-erosion-in-collaboration",
  "reviewer-burden",
  "developer-accountability",
  "knowledge-ecosystem-degradation",
  "none",
  "unknown",
] as const;

export type BurdenDimension = (typeof BURDEN_DIMENSIONS)[number];

export type BurdenSourceCode = (typeof DEVELOPER_BURDEN_RUBRIC.dimensions)[number]["sourceCode"];

export type LowEffortFailurePattern = {
  readonly id: string;
  readonly description: string;
  readonly sourceCode: BurdenSourceCode;
};

/**
 * Six concrete low-effort reply failure patterns mapped onto the five adapted
 * diagnostic dimensions. Diagnostic only — never summed or treated as an
 * authorship label.
 */
export const LOW_EFFORT_FAILURE_PATTERNS = [
  {
    id: "plausible-but-unsupported",
    description: "Technically plausible but unsupported.",
    sourceCode: "trust-erosion-in-collaboration",
  },
  {
    id: "extra-recipient-work",
    description: "Creates additional work for the recipient.",
    sourceCode: "reviewer-burden",
  },
  {
    id: "repeats-existing-answer",
    description: "Repeats an existing answer.",
    sourceCode: "knowledge-ecosystem-degradation",
  },
  {
    id: "outdated-recommendation",
    description: "Confidently recommends an outdated solution.",
    sourceCode: "knowledge-ecosystem-degradation",
  },
  {
    id: "disguised-promotion",
    description: "Disguises promotion as advice.",
    sourceCode: "developer-accountability",
  },
  {
    id: "generic-without-constraints",
    description:
      "Gives generic AI-generated guidance without addressing constraints.",
    sourceCode: "producer-comprehension-gap",
  },
] as const satisfies readonly LowEffortFailurePattern[];

export type DeveloperBurdenInput = {
  draft: string;
  evidence?: string;
  decide?: DecideFn;
  modelId?: string;
};

export type DeveloperBurdenAssessment = {
  dimension: BurdenDimension;
  confidence: number;
  probabilities: Record<string, number>;
  evidence: string | null;
  rationale: string;
  rubricVersion: string;
};

const NONE_CRITERION =
  "No listed developer-burden dimension applies to this draft.";
const UNKNOWN_CRITERION =
  "The draft and evidence are not sufficient to choose a developer-burden dimension.";

export function buildDeveloperBurdenQuestions(): DecisionQuestions {
  const criteria: Record<string, string> = {};
  for (const dimension of DEVELOPER_BURDEN_RUBRIC.dimensions) {
    criteria[dimension.sourceCode] = dimension.adaptedCheck;
  }
  criteria.none = NONE_CRITERION;
  criteria.unknown = UNKNOWN_CRITERION;
  return {
    dimension: {
      type: "choice",
      instructions: `Assess the developer burden of this technical-reply draft. ${DEVELOPER_BURDEN_RUBRIC.assessment}`,
      criteria,
    },
  };
}

function requireDraft(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Draft is required.");
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Draft is required.");
  return trimmed.slice(0, MAX_DEVELOPER_BURDEN_DRAFT_CHARS);
}

function boundEvidence(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_DEVELOPER_BURDEN_EVIDENCE_CHARS);
}

function isBurdenDimension(value: string): value is BurdenDimension {
  return (BURDEN_DIMENSIONS as readonly string[]).includes(value);
}

function readDimension(answer: DecisionAnswer | undefined): BurdenDimension {
  if (!answer || answer.type !== "choice" || typeof answer.choice !== "string") {
    throw new Error(DEVELOPER_BURDEN_ERROR);
  }
  if (!isBurdenDimension(answer.choice)) {
    throw new Error(DEVELOPER_BURDEN_ERROR);
  }
  return answer.choice;
}

function sanitizeProbabilities(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const output: Record<string, number> = {};
  for (const key of BURDEN_DIMENSIONS) {
    const entry = raw[key];
    if (
      typeof entry === "number" &&
      Number.isFinite(entry) &&
      entry >= 0 &&
      entry <= 1
    ) {
      output[key] = entry;
    }
  }
  return output;
}

function rationaleFor(dimension: BurdenDimension, confidence: number): string {
  let detail: string;
  if (dimension === "none") {
    detail = `Selected dimension: none. ${NONE_CRITERION}`;
  } else if (dimension === "unknown") {
    detail = `Selected dimension: unknown. ${UNKNOWN_CRITERION}`;
  } else {
    const entry = DEVELOPER_BURDEN_RUBRIC.dimensions.find(
      (candidate) => candidate.sourceCode === dimension,
    );
    detail = `Selected dimension: ${dimension} — ${entry?.adaptedCheck ?? ""}`;
  }
  return `${detail} Confidence ${confidence.toFixed(3)}. Diagnostic only; not an authorship judgment.`;
}

/**
 * One choice decide call; returns one dimension (or none/unknown) with
 * bounded evidence and a fixed safe error on refusal/malformed answers.
 */
export async function assessDeveloperBurden(
  input: DeveloperBurdenInput,
): Promise<DeveloperBurdenAssessment> {
  const draft = requireDraft(input.draft);
  const evidence = boundEvidence(input.evidence);
  const decide = input.decide ?? decideQuestions;

  let result;
  try {
    result = await decide({
      modelId: resolveDecisionModelId(input.modelId),
      state: {
        draft,
        evidence,
        rubricVersion: DEVELOPER_BURDEN_RUBRIC_VERSION,
      },
      questions: buildDeveloperBurdenQuestions(),
    });
  } catch {
    throw new Error(DEVELOPER_BURDEN_ERROR);
  }
  const answers = result?.answers;
  if (!answers || typeof answers !== "object") {
    throw new Error(DEVELOPER_BURDEN_ERROR);
  }

  const answer = answers.dimension;
  const dimension = readDimension(answer);
  const probabilities = sanitizeProbabilities(
    answer && answer.type === "choice" ? answer.probabilities : undefined,
  );
  const confidence =
    typeof probabilities[dimension] === "number" ? probabilities[dimension] : 0;

  return {
    dimension,
    confidence,
    probabilities,
    evidence,
    rationale: rationaleFor(dimension, confidence),
    rubricVersion: DEVELOPER_BURDEN_RUBRIC_VERSION,
  };
}
