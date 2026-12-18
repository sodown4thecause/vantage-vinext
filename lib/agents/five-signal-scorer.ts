import { obj } from "@earendil-works/pi-schema";
import type { Registry } from "@earendil-works/pi-durable";
import { FeatureAgent } from "@/lib/agents/feature-agent";
import type { RankedConversation } from "@/lib/agents/types";
import type { CollectedConversation } from "@/lib/collectors/types";
import {
  compareRanked,
  scoreConversation,
  SCORER_VERSION,
  type ConversationScorer,
  type ProductProfile,
} from "@/lib/scoring/five-signals";

/**
 * `FiveSignalScorerAgent` (ADR Section 1, issue #7): scores each collected
 * conversation on fit, intent, evidence, momentum and timing, plus
 * draftability and a human-readable rationale, and stores the ranked rows in
 * DO state. Batches are idempotent per (thread URL, scorer version): threads
 * already ranked at SCORER_VERSION are skipped, not rescored.
 *
 * The heuristic scorer is deterministic and free. The CostContext seam from
 * Slice 10 is carried on every score call so a future paid enrichment hook
 * attaches behind the durable approval gate without an API change — no such
 * enrichment exists yet and no model call happens by default.
 */
export class FiveSignalScorerAgent extends FeatureAgent {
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
            "momentum and timing. Prefer draftability: a thread where a genuinely helpful, " +
            "expert-first answer can win beats one where a link could be inserted. Scoring is " +
            `deterministic and free at scorer version ${SCORER_VERSION}; never invent signals ` +
            "you have not computed.",
        },
      ],
      tools: [
        {
          name: "list_ranked",
          description: "List the top five-signal-ranked conversations stored in this workspace.",
          parameters: obj({}),
          replay: "safe",
          async execute() {
            const ranked = await agent.listRanked(20);
            return {
              output: [{
                type: "text",
                text: JSON.stringify(ranked.map(r => ({
                  url: r.conversation.url, title: r.conversation.title,
                  overall: r.score.overall, draftable: r.score.draftable,
                }))),
              }],
            };
          },
        },
      ],
    });
  }

  /**
   * Score a batch and store it. The handoff target for `GtmCollectorAgent`
   * output (typed DO RPC), also callable from any channel.
   */
  async scoreBatch(
    conversations: CollectedConversation[],
    profile: ProductProfile,
    operationId: string,
    scorer?: ConversationScorer,
  ): Promise<{ scored: number; skipped: number; ranked: RankedConversation[] }> {
    const alreadyRanked = this.conversations.rankedUrls(
      scorer?.version ?? SCORER_VERSION,
    );
    const ranked: RankedConversation[] = [];
    let skipped = 0;
    for (const conversation of conversations) {
      if (alreadyRanked.has(conversation.url)) {
        skipped += 1;
        continue;
      }
      alreadyRanked.add(conversation.url);
      const score = scorer
        ? await scorer.score(conversation, profile)
        : scoreConversation(conversation, profile, {
            cost: { sourceKey: "five-signal-scorer" },
          });
      const row: RankedConversation = {
        conversation, score, operationId, rankedAt: new Date().toISOString(),
      };
      this.conversations.upsertRanked(row);
      ranked.push(row);
    }
    ranked.sort(compareRanked);
    return { scored: ranked.length, skipped, ranked };
  }

  async listRanked(limit = 50): Promise<RankedConversation[]> {
    return this.conversations.listRanked(limit);
  }
}
