import { isPaidCallDenied } from "@/lib/providers/paid-call";
import type {
  EvalArm,
  EvalCandidate,
  FrozenHoldoutThread,
} from "./types";
import { seededArmOrder, threadKey } from "./core";

/**
 * Learning loop #198: pairwise model pre-screen before blind human eval.
 *
 * Asks the decision model one choice question per thread for each arm pair
 * against baseline, twice with positions swapped (the replayPairwiseClef2
 * idea). A pair is stable only when both orders agree with confidence >= 0.7.
 * Unstable or disagreeing threads go to the human queue first. Model verdicts
 * never promote: the human approval + blind lift gate is unchanged.
 */

export const PAIRWISE_CHOICES = ["first", "second", "tie", "neither"] as const;
export type PairwiseChoice = (typeof PAIRWISE_CHOICES)[number];
export const PAIRWISE_STABLE_CONFIDENCE = 0.7;

export function isPairwiseChoice(value: unknown): value is PairwiseChoice {
  return typeof value === "string" && (PAIRWISE_CHOICES as readonly string[]).includes(value);
}

export type PairwiseComparatorInput = {
  threadKey: string;
  community: string;
  threadId: string;
  firstArm: EvalArm;
  secondArm: EvalArm;
  firstText: string;
  secondText: string;
};

export type PairwiseComparatorResult = {
  choice: PairwiseChoice;
  confidence: number | null;
};

export type PairwiseComparator = (
  input: PairwiseComparatorInput,
) => Promise<PairwiseComparatorResult>;

export type PairwiseOrderResult = {
  order: [EvalArm, EvalArm];
  choice: PairwiseChoice;
  winner: EvalArm | "tie" | "neither";
  confidence: number | null;
  /** True when the comparator failed (never treated as agreement). */
  failed?: boolean;
};

export type PairwisePairResult = {
  arms: [EvalArm, EvalArm];
  forward: PairwiseOrderResult;
  reversed: PairwiseOrderResult;
  agreed: boolean;
  stable: boolean;
  winner: EvalArm | "tie" | "neither" | "disagree";
};

export type ThreadPairwisePreScreen = {
  pairs: PairwisePairResult[];
  stable: boolean;
  needsHumanFirst: boolean;
};

export type PairwisePreScreen = {
  threshold: number;
  threads: Record<string, ThreadPairwisePreScreen>;
  /** Thread keys in human review order: unstable/disagreeing first. */
  reviewOrder: string[];
};

export function canonicalPairwiseWinner(
  choice: PairwiseChoice,
  firstArm: EvalArm,
  secondArm: EvalArm,
): EvalArm | "tie" | "neither" {
  if (choice === "first") return firstArm;
  if (choice === "second") return secondArm;
  return choice;
}

function confidencePasses(confidence: number | null, threshold: number): boolean {
  return typeof confidence === "number" && Number.isFinite(confidence) && confidence >= threshold;
}

export async function preScreenPair(input: {
  threadKey: string;
  community: string;
  threadId: string;
  firstArm: EvalArm;
  secondArm: EvalArm;
  firstText: string;
  secondText: string;
  comparator: PairwiseComparator;
  threshold?: number;
}): Promise<PairwisePairResult> {
  const threshold = input.threshold ?? PAIRWISE_STABLE_CONFIDENCE;
  const ask = async (
    order: [EvalArm, EvalArm],
  ): Promise<PairwiseOrderResult> => {
    const [firstArm, secondArm] = order;
    const firstText = firstArm === input.firstArm ? input.firstText : input.secondText;
    const secondText = secondArm === input.firstArm ? input.firstText : input.secondText;
    try {
      const result = await input.comparator({
        threadKey: input.threadKey,
        community: input.community,
        threadId: input.threadId,
        firstArm,
        secondArm,
        firstText,
        secondText,
      });
      const choice = isPairwiseChoice(result.choice) ? result.choice : "tie";
      return {
        order,
        choice,
        winner: canonicalPairwiseWinner(choice, firstArm, secondArm),
        confidence:
          typeof result.confidence === "number" && Number.isFinite(result.confidence)
            ? result.confidence
            : null,
      };
    } catch (error) {
      // A cap denial is terminal: stop the pre-screen instead of writing a
      // denial event for every remaining pair/thread.
      if (isPaidCallDenied(error)) throw error;
      // A model error is never a promotion signal; treat the pair as unstable.
      return {
        order,
        choice: "tie",
        winner: "tie",
        confidence: null,
        failed: true,
      };
    }
  };
  const forward = await ask([input.firstArm, input.secondArm]);
  const reversed = await ask([input.secondArm, input.firstArm]);
  const agreed =
    !forward.failed && !reversed.failed && forward.winner === reversed.winner;
  const stable =
    agreed &&
    confidencePasses(forward.confidence, threshold) &&
    confidencePasses(reversed.confidence, threshold);
  return {
    arms: [input.firstArm, input.secondArm],
    forward,
    reversed,
    agreed,
    stable,
    winner: agreed ? forward.winner : "disagree",
  };
}

export async function preScreenEvalRun(input: {
  seed: number;
  threads: readonly FrozenHoldoutThread[];
  candidates: Record<string, EvalCandidate[]>;
  comparator: PairwiseComparator;
  threshold?: number;
}): Promise<PairwisePreScreen> {
  const threshold = input.threshold ?? PAIRWISE_STABLE_CONFIDENCE;
  const threads: Record<string, ThreadPairwisePreScreen> = {};
  const keysInOrder: string[] = [];
  let capDenied = false;
  for (const thread of input.threads) {
    const key = threadKey(thread.community, thread.threadId);
    keysInOrder.push(key);
    if (capDenied) {
      threads[key] = { pairs: [], stable: false, needsHumanFirst: true };
      continue;
    }
    const order = seededArmOrder(input.seed, thread.community, thread.threadId);
    const candidates = input.candidates[key] ?? [];
    const textOf = (arm: EvalArm) => candidates.find((c) => c.arm === arm)?.text ?? "";
    const pairs: PairwisePairResult[] = [];
    try {
      for (const arm of order) {
        if (arm === "baseline") continue;
        const pair = order.filter((candidate) => candidate === "baseline" || candidate === arm);
        const firstArm = pair[0]!;
        const secondArm = pair[1]!;
        pairs.push(
          await preScreenPair({
            threadKey: key,
            community: thread.community,
            threadId: thread.threadId,
            firstArm,
            secondArm,
            firstText: textOf(firstArm),
            secondText: textOf(secondArm),
            comparator: input.comparator,
            threshold,
          }),
        );
      }
    } catch (error) {
      if (!isPaidCallDenied(error)) throw error;
      capDenied = true;
      threads[key] = { pairs: [], stable: false, needsHumanFirst: true };
      continue;
    }
    const stable = pairs.every((pair) => pair.stable);
    threads[key] = { pairs, stable, needsHumanFirst: !stable };
  }
  const unstable = keysInOrder.filter((key) => threads[key]!.needsHumanFirst);
  const stableKeys = keysInOrder.filter((key) => !threads[key]!.needsHumanFirst);
  return { threshold, threads, reviewOrder: [...unstable, ...stableKeys] };
}

export type PairwiseAgreement = {
  arms: [EvalArm, EvalArm];
  modelWinner: EvalArm | "tie" | "neither" | "disagree";
  humanPreferred: EvalArm | null;
  agree: boolean | null;
};

/** Compare the model's pair winner with the human's chosen arm. */
export function pairwiseHumanAgreements(
  preScreen: PairwisePreScreen | undefined,
  key: string,
  humanPreferredArm: EvalArm | null,
): PairwiseAgreement[] {
  const thread = preScreen?.threads[key];
  if (!thread) return [];
  return thread.pairs.map((pair) => {
    const modelWinner = pair.winner;
    const humanInPair =
      humanPreferredArm !== null && pair.arms.includes(humanPreferredArm)
        ? humanPreferredArm
        : null;
    const modelInPair =
      modelWinner === "baseline" ||
      modelWinner === "exemplar_retrieval" ||
      modelWinner === "proposed_skill";
    const agree =
      humanInPair !== null && modelInPair ? humanInPair === modelWinner : null;
    return {
      arms: pair.arms,
      modelWinner,
      humanPreferred: humanInPair,
      agree,
    };
  });
}
