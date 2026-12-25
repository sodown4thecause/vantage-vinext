import { emitDecisionCall, hashDecisionState } from "@/lib/ai/decision-calls";
import type { DecisionCallSink } from "@/lib/ai/decision-calls";

import {
  buildOutcomeState,
  createOutcomeLabeller,
  OUTCOME_LABEL_THRESHOLD,
  OUTCOME_REGEX_MODEL_ID,
  outcomeVerdictString,
  type OutcomeLabeller,
} from "./outcome-labeller";
import type { FollowUpReply, FollowUpWatch } from "./types";
import {
  followUpWatchStatus,
  inScopeFollowUpReply,
  regexOutcomeLabels,
} from "./watcher";

/**
 * Runs the regex labels and the decision-model labeller side by side on every
 * in-scope reply, writing both to decision_calls (stage outcome). The regex
 * remains the source of truth; a model failure never changes a watch.
 */

export function outcomeShadowEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.VANTAGE_OUTCOME_SHADOW?.trim().toLowerCase() === "off") return false;
  return Boolean(
    env.NEON_AI_GATEWAY_BASE_URL?.trim() &&
      env.NEON_AI_GATEWAY_TOKEN?.trim(),
  );
}

export type OutcomeShadowResult = {
  evaluated: number;
  regexLogged: number;
  modelLogged: number;
};

export async function runOutcomeShadow(input: {
  workspaceId: string;
  watch: FollowUpWatch;
  replies: readonly FollowUpReply[];
  now: number;
  labeller?: OutcomeLabeller | null;
  sink?: DecisionCallSink;
  env?: Record<string, string | undefined>;
}): Promise<OutcomeShadowResult> {
  const empty: OutcomeShadowResult = { evaluated: 0, regexLogged: 0, modelLogged: 0 };
  if (followUpWatchStatus(input.watch, input.now) !== "active") return empty;
  const env = input.env ?? process.env;
  const labeller =
    input.labeller !== undefined
      ? input.labeller
      : outcomeShadowEnabled(env)
        ? createOutcomeLabeller({
            workspaceId: input.workspaceId,
            ...(input.sink ? { sink: input.sink } : {}),
          })
        : null;
  if (!labeller) return empty;
  const postedAt = Date.parse(input.watch.postedAt);
  let evaluated = 0;
  let regexLogged = 0;
  let modelLogged = 0;
  for (const reply of input.replies) {
    if (reply.authorIsFounder) continue;
    if (!inScopeFollowUpReply(input.watch, reply, postedAt, input.now)) continue;
    evaluated += 1;
    const regex = regexOutcomeLabels(reply);
    const stateSha256 = await hashDecisionState(buildOutcomeState(reply));
    const logged = await emitDecisionCall(
      {
        workspaceId: input.workspaceId,
        threadKey: input.watch.threadPermalink,
        stage: "outcome",
        modelId: OUTCOME_REGEX_MODEL_ID,
        stateSha256,
        probabilities: {
          fixConfirmed: regex.fixConfirmed ? 1 : 0,
          disagreement: regex.disagreement ? 1 : 0,
          stillBroken: regex.stillBroken ? 1 : 0,
        },
        confidence: null,
        threshold: OUTCOME_LABEL_THRESHOLD,
        verdict: outcomeVerdictString(regex),
        latencyMs: 0,
        inputTokens: 0,
      },
      input.sink,
    );
    if (logged) regexLogged += 1;
    try {
      await labeller(reply, {
        workspaceId: input.workspaceId,
        threadKey: input.watch.threadPermalink,
        watchId: input.watch.id,
      });
      modelLogged += 1;
    } catch {
      // The regex stays the source of truth; a model error logs nothing extra.
    }
  }
  return { evaluated, regexLogged, modelLogged };
}
