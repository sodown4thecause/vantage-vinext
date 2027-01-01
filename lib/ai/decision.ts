import {
  experimental_decide,
  type Experimental_DecisionModel,
  type Experimental_DecisionQuestion,
  type JSONValue,
} from "ai";
import { neon } from "@neon/ai-sdk-provider";
import {
  emitDecisionCall,
  hashDecisionState,
  probabilitiesFromAnswers,
  resolveVerdict,
  type DecisionCallContext,
} from "./decision-calls";

export const DEFAULT_DECISION_MODEL = "typesafeai-jev-1-14-0";
export const ALTERNATE_DECISION_MODEL = "openjev-qwen35-4b";

/** Resolve the decision model id: explicit override, env, then default. */
export function resolveDecisionModelId(
  modelId?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return modelId?.trim() || env.VANTAGE_DECISION_MODEL?.trim() || DEFAULT_DECISION_MODEL;
}

export type DecisionAnswer =
  | { type: "score"; score: number; probabilities?: Record<string, number> }
  | { type: "boolean"; probability: number }
  | { type: "choice"; choice: string; probabilities?: Record<string, number> }
  | { type: "box"; box: { top: number; bottom: number; left: number; right: number } }
  | { type: "refusal" };

export type DecisionQuestions = Record<string, Experimental_DecisionQuestion>;

export type DecideInput = {
  modelId?: string;
  state: unknown;
  questions: DecisionQuestions;
  /** Logging context: stage/thread key/verdict/sink. Never raw thread text. */
  call?: DecisionCallContext;
};

export type DecisionUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
};

export type DecisionProviderMetadata = {
  neon?: { confidence?: Record<string, number> };
  [key: string]: unknown;
};

export type DecideResult = {
  answers: Record<string, DecisionAnswer>;
  usage?: DecisionUsage;
  providerMetadata?: DecisionProviderMetadata;
  modelId?: string;
  latencyMs?: number;
};

/** Injectable seam: one typed decide call, answers only (no provider body). */
export type DecideFn = (input: DecideInput) => Promise<DecideResult>;

/**
 * Runs one typed multi-question decision against the Neon gateway decision
 * model. Inputs are passed as JSON state; provider errors throw. A per-question
 * refusal is returned as `{ type: "refusal" }` in `answers` so callers can
 * reject that specific question with their own fixed safe error.
 */
export async function decideQuestions({
  modelId,
  state,
  questions,
  call,
}: DecideInput): Promise<DecideResult> {
  const resolvedModelId = resolveDecisionModelId(modelId);
  // The provider package ships its own v4 structural types that are narrower
  // than the AI SDK's; the runtime call contract is the same.
  const model = neon.decisionModel(resolvedModelId) as unknown as Experimental_DecisionModel;
  const started = performance.now();
  const result = await experimental_decide({
    model,
    state: [{ type: "json", value: state as JSONValue }],
    questions,
  });
  const latencyMs = performance.now() - started;
  const answers = result.answers as unknown as Record<string, DecisionAnswer>;
  const usage = (result as { usage?: DecisionUsage }).usage;
  const providerMetadata = (result as { providerMetadata?: DecisionProviderMetadata })
    .providerMetadata;
  if (!call?.suppressLog) {
    void emitDecisionCall(
      {
        workspaceId: call?.workspaceId ?? null,
        threadKey: call?.threadKey ?? null,
        runId: call?.runId ?? null,
        stage: call?.stage ?? "other",
        modelId: resolvedModelId,
        stateSha256: await hashDecisionState(state),
        probabilities: probabilitiesFromAnswers(answers),
        confidence: providerMetadata?.neon?.confidence ?? null,
        threshold: call?.threshold ?? null,
        thresholds: call?.thresholds ?? null,
        verdict: resolveVerdict(call?.verdict, answers),
        latencyMs,
        inputTokens: usage?.inputTokens ?? null,
      },
      call?.sink,
    );
  }
  return {
    answers,
    ...(usage ? { usage } : {}),
    ...(providerMetadata ? { providerMetadata } : {}),
    modelId: resolvedModelId,
    latencyMs,
  };
}

export type DecisionInput =
  | string
  | Readonly<Record<string, JSONValue | undefined>>
  | readonly JSONValue[];

/** Optional SDK limits. Callers that charge per attempt set maxRetries to 0. */
export type ModelCallLimits = { maxRetries?: number; abortSignal?: AbortSignal };

export type DecideChoiceInput = {
  modelId?: string;
  state: unknown;
  question: {
    instructions: DecisionInput;
    criteria: Readonly<Record<string, DecisionInput | null>>;
  };
  /** Logging context: stage/thread key/verdict/sink. Never raw thread text. */
  call?: DecisionCallContext;
  limits?: ModelCallLimits;
};

/**
 * Runs one bounded choice question against the Neon gateway decision model.
 * Inputs are passed as JSON state; provider errors and refusals throw without
 * echoing the raw provider body.
 */
export type DecideChoiceResult = {
  choice: string;
  probabilities?: Record<string, number>;
  confidence: number | null;
  usage?: DecisionUsage;
  modelId: string;
  latencyMs: number;
};

export async function decideChoiceDetailed({
  modelId,
  state,
  question,
  call,
  limits,
}: DecideChoiceInput): Promise<DecideChoiceResult> {
  const resolvedModelId = resolveDecisionModelId(modelId);
  // The provider package ships its own v4 structural types that are narrower
  // than the AI SDK's; the runtime call contract is the same.
  const model = neon.decisionModel(
    resolvedModelId,
  ) as unknown as Experimental_DecisionModel;
  const started = performance.now();
  const result = await experimental_decide({
    model,
    state: [{ type: "json", value: state as JSONValue }],
    questions: {
      answer: {
        type: "choice",
        instructions: question.instructions,
        criteria: question.criteria,
      },
    },
    ...limits,
  });
  const latencyMs = performance.now() - started;
  const answer = result.answers?.answer;
  if (!answer || answer.type !== "choice" || typeof answer.choice !== "string") {
    throw new Error("Decision model refused or returned no choice.");
  }
  if (!Object.prototype.hasOwnProperty.call(question.criteria, answer.choice)) {
    throw new Error(`Decision model returned an unknown choice: ${answer.choice}`);
  }
  const answers = result.answers as unknown as Record<string, DecisionAnswer>;
  const usage = (result as { usage?: DecisionUsage }).usage;
  const providerMetadata = (result as { providerMetadata?: DecisionProviderMetadata })
    .providerMetadata;
  const confidenceMap = providerMetadata?.neon?.confidence;
  const confidence =
    typeof confidenceMap?.answer === "number" && Number.isFinite(confidenceMap.answer)
      ? confidenceMap.answer
      : null;
  if (!call?.suppressLog) {
    void emitDecisionCall(
      {
        workspaceId: call?.workspaceId ?? null,
        threadKey: call?.threadKey ?? null,
        runId: call?.runId ?? null,
        stage: call?.stage ?? "other",
        modelId: resolvedModelId,
        stateSha256: await hashDecisionState(state),
        probabilities: probabilitiesFromAnswers(answers),
        confidence: confidenceMap ?? null,
        threshold: call?.threshold ?? null,
        thresholds: call?.thresholds ?? null,
        verdict: resolveVerdict(call?.verdict, answers) ?? answer.choice,
        latencyMs,
        inputTokens: usage?.inputTokens ?? null,
      },
      call?.sink,
    );
  }
  return {
    choice: answer.choice,
    ...(answer.probabilities ? { probabilities: answer.probabilities } : {}),
    confidence,
    ...(usage ? { usage } : {}),
    modelId: resolvedModelId,
    latencyMs,
  };
}

export async function decideChoice(input: DecideChoiceInput): Promise<string> {
  return (await decideChoiceDetailed(input)).choice;
}
