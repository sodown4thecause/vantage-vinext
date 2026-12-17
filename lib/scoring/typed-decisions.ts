import type { CollectedConversation } from "@/lib/collectors/types";
import {
  decideQuestions,
  resolveDecisionModelId,
  type DecideFn,
  type DecisionAnswer,
  type DecisionQuestions,
} from "@/lib/ai/decision";
import {
  SIGNAL_WEIGHTS,
  type ConversationScorer,
  type FiveSignalScore,
  type ProductProfile,
  type SignalName,
  type SignalScore,
} from "@/lib/scoring/five-signals";

/**
 * Typed decision scorer: one `experimental_decide` call asks five ordered
 * `score` questions plus one `boolean` draftability question against the Neon
 * gateway decision model. Injected `decide` functions make tests pure; no live
 * model call happens by default because callers must opt in through the seam.
 */
export const TYPED_SCORER_VERSION = "five-signals/decision-1.0.0";
export const DEFAULT_DRAFTABLE_THRESHOLD = 0.65;

const SIGNALS: readonly SignalName[] = [
  "fit",
  "intent",
  "evidence",
  "momentum",
  "timing",
];

/** Ordered level descriptions; 5 levels normalize index 0..4 to 0..1. */
export const SIGNAL_CRITERIA: Record<SignalName, readonly string[]> = {
  fit: [
    "No overlap with the product's domain or target audience.",
    "Weak incidental overlap with the product's domain.",
    "Moderately relevant to the product's domain or audience.",
    "Strong fit with the product's domain or audience.",
    "Direct, high-intent fit with the product's domain or audience.",
  ],
  intent: [
    "No question, request, or unmet need; announcement or noise.",
    "Vague mention, but no clear question or request.",
    "General question or interest in the problem space.",
    "Clear question or buying intent seeking a solution.",
    "Explicit request for recommendations, alternatives, or how to solve the problem now.",
  ],
  evidence: [
    "No concrete details or context to ground a reply.",
    "Very thin context; mostly generalities.",
    "Some specifics such as a stack, symptom, or example.",
    "Concrete details, numbers, or links that ground a useful reply.",
    "Rich, specific evidence a grounded expert answer can build on directly.",
  ],
  momentum: [
    "Dormant or no engagement signals.",
    "Minimal activity or engagement.",
    "Moderate discussion activity.",
    "Active thread with meaningful replies or interest.",
    "Highly active thread with strong reply or engagement momentum.",
  ],
  timing: [
    "Stale thread well past a useful reply window.",
    "Old thread unlikely to attract fresh attention.",
    "Moderately aged thread; some chance of visibility.",
    "Recent thread with good chance of visibility.",
    "Very fresh thread posted within hours.",
  ],
};

const DRAFTABLE_CRITERIA = {
  true: "A genuinely helpful, expert-first answer can win here; a link insertion would not be enough.",
  false: "No expert-first answer is likely to win here, or a reply would only insert a link.",
} as const;

export const DRAFTABLE_QUESTION_INSTRUCTIONS =
  "Could this founder write a genuinely helpful, expert-first answer that wins this thread?";

export function buildTypedScoringQuestions(): DecisionQuestions {
  const questions: DecisionQuestions = {};
  for (const name of SIGNALS) {
    questions[name] = {
      type: "score",
      instructions: `Score the conversation's ${name} signal for this product profile.`,
      criteria: SIGNAL_CRITERIA[name],
    };
  }
  questions.draftable = {
    type: "boolean",
    instructions: DRAFTABLE_QUESTION_INSTRUCTIONS,
    criteria: DRAFTABLE_CRITERIA,
  };
  return questions;
}

export type TypedScoreOptions = {
  /** Injected decide function for tests; defaults to the Neon gateway model. */
  decide?: DecideFn;
  modelId?: string;
  /** Probability cutoff for draftable; default 0.65. */
  draftableThreshold?: number;
  /** Injectable clock for deterministic state; epoch ms. */
  now?: number;
};

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function resolveThreshold(value: number | undefined): number {
  const threshold = value ?? DEFAULT_DRAFTABLE_THRESHOLD;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError(
      "Draftable threshold must be a finite probability between 0 and 1.",
    );
  }
  return threshold;
}

function buildState(
  conversation: CollectedConversation,
  profile: ProductProfile,
  now: number,
) {
  return {
    conversation: {
      url: conversation.url,
      title: conversation.title,
      text: conversation.text,
      postedAt: conversation.postedAt ?? null,
      metrics: conversation.metrics ?? null,
    },
    profile: {
      name: profile.name ?? null,
      keywords: [...profile.keywords],
      competitorNames: [...(profile.competitorNames ?? [])],
    },
    referenceTime: new Date(now).toISOString(),
  };
}

function readScoreAnswer(
  name: SignalName,
  answer: DecisionAnswer | undefined,
  levelCount: number,
): SignalScore {
  if (!answer) {
    throw new Error(`Decision model returned no answer for "${name}".`);
  }
  if (answer.type === "refusal") {
    throw new Error(`Decision model refused to score "${name}".`);
  }
  if (
    answer.type !== "score" ||
    typeof answer.score !== "number" ||
    !Number.isFinite(answer.score)
  ) {
    throw new Error(`Decision model returned an invalid score for "${name}".`);
  }
  const maxLevel = Math.max(1, levelCount - 1);
  const normalized = round3(clamp01(answer.score / maxLevel));
  return {
    score: normalized,
    rationale: `Typed decision scored ${name} at ${normalized} (level ${round3(answer.score)} of ${maxLevel}).`,
  };
}

function readProbability(
  id: string,
  answer: DecisionAnswer | undefined,
): number {
  if (!answer) {
    throw new Error(`Decision model returned no answer for "${id}".`);
  }
  if (answer.type === "refusal") {
    throw new Error(`Decision model refused to answer "${id}".`);
  }
  if (
    answer.type !== "boolean" ||
    typeof answer.probability !== "number" ||
    !Number.isFinite(answer.probability) ||
    answer.probability < 0 ||
    answer.probability > 1
  ) {
    throw new Error(`Decision model returned an invalid probability for "${id}".`);
  }
  return answer.probability;
}

/** Score one conversation with a single typed decision call. */
export async function scoreConversationTyped(
  conversation: CollectedConversation,
  profile: ProductProfile,
  options: TypedScoreOptions = {},
): Promise<FiveSignalScore> {
  const threshold = resolveThreshold(options.draftableThreshold);
  const now = options.now ?? Date.now();
  const questions = buildTypedScoringQuestions();
  const decide = options.decide ?? decideQuestions;

  let result;
  try {
    result = await decide({
      modelId: resolveDecisionModelId(options.modelId),
      state: buildState(conversation, profile, now),
      questions,
    });
  } catch {
    // Never echo provider response bodies or raw errors back to callers.
    throw new Error("Decision model call failed; no typed score was produced.");
  }

  const answers = result?.answers;
  if (!answers || typeof answers !== "object") {
    throw new Error("Decision model returned no answers.");
  }

  const signals = {} as Record<SignalName, SignalScore>;
  for (const name of SIGNALS) {
    signals[name] = readScoreAnswer(
      name,
      answers[name],
      SIGNAL_CRITERIA[name].length,
    );
  }
  const draftableProbability = readProbability("draftable", answers.draftable);
  const overall = round3(
    SIGNALS.reduce(
      (sum, name) => sum + signals[name].score * SIGNAL_WEIGHTS[name],
      0,
    ),
  );

  return {
    signals,
    overall,
    draftable: draftableProbability >= threshold,
    scorerVersion: TYPED_SCORER_VERSION,
  };
}

/** Seam for scan / FiveSignalScorerAgent: opt in to the typed scorer explicitly. */
export function createTypedDecisionScorer(options: TypedScoreOptions = {}): ConversationScorer {
  return {
    version: TYPED_SCORER_VERSION,
    score: (conversation, profile) =>
      scoreConversationTyped(conversation, profile, options),
  };
}
