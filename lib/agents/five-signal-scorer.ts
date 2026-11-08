import { obj } from "@earendil-works/pi-schema";
import type { Registry } from "@earendil-works/pi-durable";
import { FeatureAgent } from "@/lib/agents/feature-agent";
import type { RankedScorerStub } from "@/lib/agents/rpc";
import { scoreConversationBatch, type ScoreBatchContext } from "@/lib/agents/score-batch";
import type { RankedConversation, ScoreBatchResult } from "@/lib/agents/types";
import type { CollectedConversation } from "@/lib/collectors/types";
import { SCORER_VERSION, type ProductProfile } from "@/lib/scoring/five-signals";

/**
 * `FiveSignalScorerAgent`: the actual persistence/handoff target for
 * GtmCollectorAgent. One instance per workspace, addressed by the same DO
 * name. `scoreBatch` is deterministic by operationId and returns rows already
 * written by that operation on a retry, rather than skipping them as foreign.
 *
 * MorningDigestAgent reads this same store through `listRanked(null)` before
 * applying its time window. Neither agent has a private mock/parallel digest
 * ranking path.
 */
export class FiveSignalScorerAgent extends FeatureAgent implements RankedScorerStub {
  readonly agentName = "FiveSignalScorerAgent";

  protected registerExtensions(registry: Registry): void {
    const agent = this;
    registry.install({
      name: "five-signal-scorer",
      sections: [
        {
          key: "preamble",
          tag: false,
          render: () =>
            "You are Vantage's five-signal scorer. Rank threads on fit, intent, evidence, " +
            "momentum and timing. Prefer draftability. Scoring is deterministic and free at " +
            `scorer version ${SCORER_VERSION}; return same-operation checkpoints unchanged and ` +
            "never invent signals you have not computed.",
        },
      ],
      tools: [
        {
          name: "list_ranked",
          description: "List five-signal-ranked conversations stored for this workspace.",
          parameters: obj({}),
          replay: "safe",
          async execute() {
            const ranked = await agent.listRanked(20);
            return {
              output: [{
                type: "text",
                text: JSON.stringify(ranked.map(row => ({
                  url: row.conversation.url,
                  title: row.conversation.title,
                  overall: row.score.overall,
                  draftable: row.score.draftable,
                }))),
              }],
            };
          },
        },
      ],
    });
  }

  /** Typed DO RPC target for GtmCollectorAgent's source checkpoints. */
  async scoreBatch(
    conversations: CollectedConversation[],
    profile: ProductProfile,
    operationId: string,
    context: Omit<ScoreBatchContext, "operationId"> = { sourceId: "five-signal-scorer" },
  ): Promise<ScoreBatchResult> {
    return scoreConversationBatch(conversations, this.conversations, profile, {
      operationId,
      sourceId: context.sourceId,
      workspaceId: context.workspaceId,
      now: context.now,
    });
  }

  /** `null` is the digest handoff's explicit request for the complete set. */
  async listRanked(limit: number | null = 50): Promise<RankedConversation[]> {
    return this.conversations.listRanked(limit);
  }
}
