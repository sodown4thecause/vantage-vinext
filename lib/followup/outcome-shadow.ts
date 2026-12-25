import { emitDecisionCall, hashDecisionState } from "@/lib/ai/decision-calls";
import type { DecisionCallSink } from "@/lib/ai/decision-calls";
import type { AdapterEnv } from "@/lib/env";
import { createDailyCapGate } from "@/lib/jobs/spend-cap";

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

export const OUTCOME_LABEL_ESTIMATE_USD = 0.001;

async function wasOutcomeLabelled(
  workspaceId: string,
  threadKey: string,
  stateSha256: string,
): Promise<boolean> {
  try {
    const { hasDatabaseUrl, getDb } = await import("@/lib/db/client");
    if (!hasDatabaseUrl()) return false;
    const { decisionCalls } = await import("@/lib/db/schema");
    const { and, eq, ne } = await import("drizzle-orm");
    const rows = await getDb()
      .select({ id: decisionCalls.id })
      .from(decisionCalls)
      .where(
        and(
          eq(decisionCalls.workspaceId, workspaceId),
          eq(decisionCalls.threadKey, threadKey),
          eq(decisionCalls.stateSha256, stateSha256),
          eq(decisionCalls.stage, "outcome"),
          ne(decisionCalls.modelId, OUTCOME_REGEX_MODEL_ID),
        ),
      )
      .limit(1);
    return rows.length > 0;
  } catch {
    // Pending migration 0014 may not be applied yet; do not block the shadow run.
    return false;
  }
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
  let labeller = input.labeller;
  if (labeller === undefined) {
    if (!outcomeShadowEnabled(env)) return empty;
    const base = createOutcomeLabeller({
      workspaceId: input.workspaceId,
      ...(input.sink ? { sink: input.sink } : {}),
    });
    const cap = createDailyCapGate(input.workspaceId, env as AdapterEnv);
    labeller = async (reply, context) =>
      cap.gate(
        {
          context: { workspaceId: input.workspaceId, sourceKey: "outcome_label" },
          provider: "neon-gateway",
          action: "outcome_label",
          estimateUsd: OUTCOME_LABEL_ESTIMATE_USD,
        },
        async () => ({ value: await base(reply, context) }),
      );
  }
  if (!labeller) return empty;
  const postedAt = Date.parse(input.watch.postedAt);
  let evaluated = 0;
  let regexLogged = 0;
  let modelLogged = 0;
  const seen = new Set<string>();
  for (const reply of input.replies) {
    if (reply.authorIsFounder) continue;
    if (!inScopeFollowUpReply(input.watch, reply, postedAt, input.now)) continue;
    const stateSha256 = await hashDecisionState(buildOutcomeState(reply));
    const identity = `${input.watch.threadPermalink}\u0000${stateSha256}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    if (await wasOutcomeLabelled(input.workspaceId, input.watch.threadPermalink, stateSha256)) {
      continue;
    }
    evaluated += 1;
    const regex = regexOutcomeLabels(reply);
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
      const result = await labeller(reply, {
        workspaceId: input.workspaceId,
        threadKey: input.watch.threadPermalink,
        watchId: input.watch.id,
      });
      if (result.logged !== false) modelLogged += 1;
    } catch {
      // The regex stays the source of truth; a model error logs nothing extra.
    }
  }
  return { evaluated, regexLogged, modelLogged };
}
