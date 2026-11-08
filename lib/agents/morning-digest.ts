import { obj, str } from "@earendil-works/pi-schema";
import type { Registry } from "@earendil-works/pi-durable";
import { buildMorningDigest, type DigestInput, type MorningDigest } from "@/lib/agents/digest";
import { FeatureAgent } from "@/lib/agents/feature-agent";

/**
 * `MorningDigestAgent` skeleton (ADR Section 1, issue #7): reads the scorer's
 * ranked output and produces the morning digest as a json-render spec
 * (DigestCard + ThreadCards) with a plain-text summary.
 *
 * Deliberately NOT wired here:
 * - Email/push delivery — `NotificationsAgent` and Liam own that; every
 *   external send is a durably approved ship-step. This agent only renders.
 * - KB-grounded drafting — drafts arrive via `DigestInput.drafts` from the
 *   KnowledgeBaseAgent-grounded drafting tool (later slice); ungrounded
 *   drafts are dropped by the builder.
 * - Cron — the per-customer morning schedule is stored as config
 *   (`setSchedule`), but the actual Worker cron trigger is on the rule-2
 *   checkpoint list, not created in this slice.
 */
export class MorningDigestAgent extends FeatureAgent {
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
            "You are Vantage's morning digest agent. Render the top ranked conversations as a " +
            "DigestCard spec with expert-first, KB-grounded draft replies. You never send " +
            "email, never post to communities, and never include a draft that lacks citations.",
        },
      ],
      tools: [
        {
          name: "build_digest",
          description: "Build the morning digest json-render spec from ranked conversations.",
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
    const ranked = input.ranked ?? this.conversations.listRanked(input.maxItems ?? 10);
    const digest = buildMorningDigest({ ...input, ranked });
    // Restart-safe: the latest digest is derived state; regenerating the same
    // window never duplicates a delivery because delivery is not ours.
    await this.ctx.storage.put("vantage:last-digest", {
      windowStart: input.windowStart, windowEnd: input.windowEnd, digest,
    });
    return digest;
  }

  async lastDigest(): Promise<unknown> {
    return this.ctx.storage.get("vantage:last-digest");
  }
}
