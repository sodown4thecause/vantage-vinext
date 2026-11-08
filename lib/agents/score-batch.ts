import type {
  RankedConversation,
  ScoreBatchResult,
} from "@/lib/agents/types";
import type { ConversationStore } from "@/lib/agents/store";
import type { CollectedConversation } from "@/lib/collectors/types";
import {
  compareRanked,
  scoreConversation,
  SCORER_VERSION,
  type ProductProfile,
} from "@/lib/scoring/five-signals";

/**
 * Pure scoring batch shared by all callers of the scorer handoff. Rows already
 * ranked at the current scorer version are skipped. Rows written by the *same*
 * operation are returned unchanged instead of being treated as foreign: that
 * is what makes a resumed (or retried RPC) run return the original batch.
 *
 * This function is synchronous so a Durable Object method call cannot
 * interleave another batch between ranking and persistence.
 */
export type ScoreBatchContext = {
  operationId: string;
  sourceId: string;
  workspaceId?: string;
  now?: string;
};

export function scoreConversationBatch(
  conversations: readonly CollectedConversation[],
  store: ConversationStore,
  profile: ProductProfile,
  context: ScoreBatchContext,
): ScoreBatchResult {
  const at = (context.now ? new Date(context.now) : new Date());
  const rankedAt = (Number.isNaN(at.getTime()) ? new Date() : at).toISOString();
  const ranked: RankedConversation[] = [];
  let skipped = 0;
  const seen = new Set<string>();

  for (const conversation of conversations) {
    if (seen.has(conversation.url)) continue;
    seen.add(conversation.url);

    const existing = store.getRanked(conversation.url);
    if (existing && existing.score.scorerVersion === SCORER_VERSION) {
      if (existing.operationId === context.operationId) {
        // Same operation resumed after a crash: keep the original ranked row.
        ranked.push(existing);
        continue;
      }
      skipped += 1;
      continue;
    }

    const score = scoreConversation(conversation, profile, {
      now: at.getTime(),
      cost: { workspaceId: context.workspaceId, sourceKey: context.sourceId },
    });
    const row: RankedConversation = {
      conversation,
      score,
      operationId: context.operationId,
      rankedAt,
    };
    store.upsertRanked(row);
    ranked.push(row);
  }

  ranked.sort(compareRanked);
  return { scored: ranked.length, skipped, ranked };
}

/**
 * Default dependency-free scorer used by unit tests and local assemblies.
 * The real DO handoff injects the same contract as the scorer stub's RPC.
 */
export function createLocalScorer(deps: {
  conversations: ConversationStore;
}): (
  conversations: readonly CollectedConversation[],
  profile: ProductProfile,
  operationId: string,
  context: ScoreBatchContext,
) => ScoreBatchResult {
  return (conversations, profile, operationId, context) =>
    scoreConversationBatch(conversations, deps.conversations, profile, {
      operationId,
      sourceId: context.sourceId,
      workspaceId: context.workspaceId,
      now: context.now,
    });
}
