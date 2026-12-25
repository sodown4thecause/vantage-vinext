import { emitDecisionCall, hashDecisionState } from "@/lib/ai/decision-calls";

import { threadKey } from "./core";
import { pairwiseHumanAgreements } from "./pairwise";
import { BLIND_LABELS, type EvalRun, type ThreadScore } from "./types";

/**
 * Log model-vs-human agreement on decision_calls (stage pairwise) after a
 * human scores a frozen thread. Only ids, arms and the agree/disagree verdict
 * are stored — never candidate text.
 */
export async function emitHumanPairwiseAgreements(input: {
  workspaceId: string;
  run: EvalRun;
  community: string;
  threadId: string;
  preferred: ThreadScore["preferred"];
}): Promise<void> {
  if (!input.run.preScreen) return;
  const key = threadKey(input.community, input.threadId);
  const order = input.run.orders[key];
  const humanArm =
    input.preferred === "none" || !order
      ? null
      : (order[BLIND_LABELS.indexOf(input.preferred)] ?? null);
  const agreements = pairwiseHumanAgreements(input.run.preScreen, key, humanArm);
  for (const agreement of agreements) {
    if (agreement.agree === null) continue;
    await emitDecisionCall({
      workspaceId: input.workspaceId,
      threadKey: key,
      stage: "pairwise",
      modelId: "human-vs-model",
      stateSha256: await hashDecisionState({
        runId: input.run.id,
        key,
        arms: agreement.arms,
        modelWinner: agreement.modelWinner,
        humanPreferred: agreement.humanPreferred,
      }),
      probabilities: { agreement: agreement.agree ? 1 : 0 },
      confidence: null,
      threshold: input.run.preScreen.threshold,
      verdict: agreement.agree ? "agree" : "disagree",
      latencyMs: 0,
      inputTokens: 0,
    });
  }
}
