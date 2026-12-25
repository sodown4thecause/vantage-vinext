import { and, asc, eq, isNull } from "drizzle-orm";

import type { DecideFn } from "@/lib/ai/decision";
import { ALTERNATE_DECISION_MODEL, resolveDecisionModelId } from "@/lib/ai/decision";
import type { DecisionCallSink } from "@/lib/ai/decision-calls";
import { getDb } from "@/lib/db/client";
import { scanPicks, threads } from "@/lib/db/schema";
import { evaluateAbstentionGate, type GatePlatform } from "@/lib/gate/abstention-gate";
import { createDecisionJudge } from "@/lib/gate/decision-judge";
import { createDailyCapGate, type SpendStore } from "@/lib/jobs/spend-cap";
import { readProblemRuntimeEnv } from "@/lib/queue/problem-runtime";

/**
 * Runs the abstention gate over a scan's picks in shadow mode (issue #180): the
 * verdict is stored beside the pick and nothing is hidden or reordered. Jev calls
 * count against the daily cap. Without gateway credentials nothing is recorded.
 */
export const JUDGE_ESTIMATE_USD = 0.002;

export type ShadowDeps = {
  env?: Record<string, string | undefined>;
  decide?: DecideFn;
  spendStore?: SpendStore;
  decisionSink?: DecisionCallSink;
};

function platformOf(url: string): GatePlatform {
  const host = new URL(url).hostname.replace(/^www\./, "");
  if (host === "news.ycombinator.com") return "hn";
  return host === "reddit.com" || host.endsWith(".reddit.com") ? "reddit" : "x";
}

export async function shadowJudgePicks(workspaceId: string, runId: string, deps: ShadowDeps = {}): Promise<void> {
  const env = deps.env ?? (await readProblemRuntimeEnv()) as Record<string, string | undefined>;
  if (!deps.decide && !(env.NEON_AI_GATEWAY_BASE_URL?.trim() && env.NEON_AI_GATEWAY_TOKEN?.trim())) return;

  const picks = await getDb()
    .select({
      id: scanPicks.id, pickedAt: scanPicks.createdAt, key: threads.threadKey,
      url: threads.url, title: threads.title, excerpt: threads.excerpt, postedAt: threads.postedAt,
    })
    .from(scanPicks)
    .innerJoin(threads, and(eq(threads.id, scanPicks.threadId), eq(threads.workspaceId, scanPicks.workspaceId)))
    .where(and(eq(scanPicks.workspaceId, workspaceId), eq(scanPicks.runId, runId), isNull(scanPicks.gateDecision)))
    .orderBy(asc(scanPicks.rank));

  const cap = createDailyCapGate(workspaceId, env, deps.spendStore);
  const model = resolveDecisionModelId(undefined, env);
  const shadowModelId = env.VANTAGE_GATE_SHADOW_MODEL?.trim() || ALTERNATE_DECISION_MODEL;
  const jev = createDecisionJudge({
    modelId: model,
    workspaceId,
    runId,
    stage: "gate",
    ...(deps.decisionSink ? { sink: deps.decisionSink } : {}),
    ...(deps.decide ? { decide: deps.decide } : {}),
  });
  const shadow = createDecisionJudge({
    modelId: shadowModelId,
    workspaceId,
    runId,
    stage: "gate",
    ...(deps.decisionSink ? { sink: deps.decisionSink } : {}),
    ...(deps.decide ? { decide: deps.decide } : {}),
  });

  for (const pick of picks) {
    const platform = platformOf(pick.url);
    const verdict = await evaluateAbstentionGate(
      {
        platform,
        community: platform,
        threadId: pick.key,
        title: pick.title,
        body: pick.excerpt,
        ageHours: (pick.pickedAt.getTime() - pick.postedAt.getTime()) / 3_600_000,
      },
      {
        mode: "shadow",
        judge: async (input) => {
          const verdict = await cap.gate(
            { context: { workspaceId, sourceKey: "gate" }, provider: "neon-gateway", action: "gate_judge", estimateUsd: JUDGE_ESTIMATE_USD },
            async () => ({ value: await jev(input) }),
          );
          // Shadow model is gated separately so the daily call cap counts both.
          if (shadowModelId !== model) {
            try {
              await cap.gate(
                { context: { workspaceId, sourceKey: "gate-shadow" }, provider: "neon-gateway", action: "gate_judge_shadow", estimateUsd: JUDGE_ESTIMATE_USD },
                async () => ({ value: await shadow(input) }),
              );
            } catch {
              // A denied or failed shadow call never changes the primary verdict.
            }
          }
          return verdict;
        },
      },
    );
    // A capped call is not a verdict: leave the rest unjudged.
    if (cap.capped()) return;
    await getDb()
      .update(scanPicks)
      .set({
        gateDecision: verdict.errorReason ? "error" : verdict.shadowDecision,
        gateReason: verdict.reason,
        gateRule: verdict.rule,
        gateModel: verdict.rule === "residual_judge" ? model : null,
        gateRationale: verdict.rationale.slice(0, 1_000),
      })
      .where(and(eq(scanPicks.id, pick.id), eq(scanPicks.workspaceId, workspaceId)));
  }
}
