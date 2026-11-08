import { obj, str } from "@earendil-works/pi-schema";
import type { Registry } from "@earendil-works/pi-durable";
import { buildMorningDigest, type DigestInput, type MorningDigest } from "@/lib/agents/digest";
import { FeatureAgent, type FeatureAgentEnv } from "@/lib/agents/feature-agent";
import type { RankedScorerNamespace } from "@/lib/agents/rpc";

export type MorningDigestEnv = FeatureAgentEnv & {
  FIVE_SIGNAL_SCORER?: RankedScorerNamespace;
};

/**
 * `MorningDigestAgent`: reads the scorer's ranked rows through typed DO RPC,
 * applies the requested postedAt window, then renders the digest spec.
 * Digest-local DO conversation tables are never a fallback data source.
 * Email/push and KB-grounded drafting remain separate owning-agent work.
 */
export class MorningDigestAgent extends FeatureAgent<MorningDigestEnv> {
  readonly agentName = "MorningDigestAgent";

  protected registerExtensions(registry: Registry): void {
    const agent = this;
    registry.install({
      name: "morning-digest",
      sections: [
        {
          key: "preamble",
          tag: false,
          render: () =>
            "You are Vantage's morning digest agent. Read ranked conversations from the " +
            "five-signal scorer handoff, filter to the requested window, and render expert-first " +
            "KB-grounded drafts. Never send email, post to communities, attach an uncited draft, " +
            "or include a link unless the thread explicitly requested one.",
        },
      ],
      tools: [
        {
          name: "build_digest",
          description: "Build a time-windowed digest from FiveSignalScorerAgent's ranked rows.",
          parameters: obj({ windowStart: str(), windowEnd: str() }),
          replay: "safe",
          async execute({ windowStart, windowEnd }) {
            const digest = await agent.buildDigest({ windowStart, windowEnd });
            return { output: [{ type: "text", text: JSON.stringify(digest.spec) }] };
          },
        },
      ],
    });
  }

  async setSchedule(cron: string): Promise<void> {
    await this.ctx.storage.put("vantage:digest-cron", cron);
  }

  async getSchedule(): Promise<string | undefined> {
    return this.ctx.storage.get<string>("vantage:digest-cron");
  }

  async buildDigest(
    input: Partial<DigestInput> & Pick<DigestInput, "windowStart" | "windowEnd">,
  ): Promise<MorningDigest> {
    let ranked = input.ranked;
    if (!ranked) {
      const scorer = this.env.FIVE_SIGNAL_SCORER;
      if (!scorer) {
        throw new Error(
          "Digest is inert: FIVE_SIGNAL_SCORER Durable Object binding is awaiting Liam's approval.",
        );
      }
      // Fetch the complete set before filtering; a global top-N query could
      // otherwise hide every in-window row behind old high-scoring threads.
      ranked = await scorer.get(scorer.idFromName(this.workspaceId)).listRanked(null);
    }
    const digest = buildMorningDigest({ ...input, ranked });
    await this.ctx.storage.put("vantage:last-digest", {
      windowStart: input.windowStart,
      windowEnd: input.windowEnd,
      digest,
    });
    return digest;
  }

  get workspaceId(): string {
    return this.ctx.id.name ?? this.ctx.id.toString();
  }

  async lastDigest(): Promise<unknown> {
    return this.ctx.storage.get("vantage:last-digest");
  }
}
