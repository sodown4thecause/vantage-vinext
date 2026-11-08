import { obj, str } from "@earendil-works/pi-schema";
import type { Registry } from "@earendil-works/pi-durable";
import { createDurableApprovalGate } from "@/lib/agents/approvals";
import { FeatureAgent, type FeatureAgentEnv } from "@/lib/agents/feature-agent";
import type { RankedScorerNamespace } from "@/lib/agents/rpc";
import { runScan } from "@/lib/agents/scan";
import { SqliteSourceCursorStore } from "@/lib/agents/store";
import type { ScanRequest, ScanResult } from "@/lib/agents/types";
import type { AdapterEnv } from "@/lib/env";
import type { ProductProfile } from "@/lib/scoring/five-signals";

/**
 * `GtmCollectorAgent`: one DO per workspace. Collection state and cursors live
 * here; ranked conversations are written through a real typed RPC handoff to
 * the workspace's `FiveSignalScorerAgent`. No silent single-DO fallback: a
 * missing scorer binding makes scans inert with an actionable error.
 *
 * Queues authenticate and dispatch in the Worker queue entrypoint
 * (lib/agents/queue-consumer.ts). A Durable Object is not a queue consumer.
 * Both GTM_COLLECTOR and FIVE_SIGNAL_SCORER bindings remain rule-2 checkpoint
 * items; this class is not exported by cloudflare.config.ts in this slice.
 */
function adapterEnv(env: Record<string, unknown>): AdapterEnv {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

export type GtmCollectorEnv = FeatureAgentEnv & {
  FIVE_SIGNAL_SCORER?: RankedScorerNamespace;
};

export class GtmCollectorAgent extends FeatureAgent<GtmCollectorEnv> {
  readonly agentName = "GtmCollectorAgent";
  protected readonly cursors: SqliteSourceCursorStore;

  constructor(ctx: DurableObjectState, env: GtmCollectorEnv) {
    super(ctx, env);
    this.cursors = new SqliteSourceCursorStore(ctx.storage.sql);
  }

  protected registerExtensions(registry: Registry): void {
    const agent = this;
    registry.install({
      name: "gtm-collector",
      sections: [
        {
          key: "preamble",
          tag: false,
          render: () =>
            "You are Vantage's GTM collector. Scheduled scans sweep configured forums and X; " +
            "each source is checkpointed before its scorer handoff. Never retry an ambiguous " +
            "metered call without a newly approved operation attempt. Report pending approvals " +
            "and terminal partial failures without claiming they are settled spend.",
        },
      ],
      tools: [
        {
          name: "run_scan",
          description:
            "Run a resumable scan and hand every source batch to FiveSignalScorerAgent. " +
            "Idempotent by operationId; metered sources require operation-scoped approval.",
          parameters: obj({ operationId: str(), queries: str() }),
          replay: "unsafe",
          async execute({ operationId, queries }) {
            const result = await agent.runScan({
              workspaceId: agent.workspaceId,
              operationId,
              sources: [{
                collector: "firecrawl-forum-sweep",
                sourceId: "forum-sweep",
                config: { queries: queries.split(",").map((query: string) => query.trim()).filter(Boolean) },
              }],
            });
            return {
              output: [{
                type: "text",
                text: JSON.stringify({
                  operationId: result.operationId,
                  replayed: result.replayed,
                  collected: result.collected,
                  scored: result.scored,
                  partial: result.partial,
                  failures: result.failures,
                }),
              }],
            };
          },
        },
      ],
    });
  }

  /** Workspace this DO belongs to; the DO id name is the workspace id. */
  get workspaceId(): string {
    return this.ctx.id.name ?? this.ctx.id.toString();
  }

  async getProfile(): Promise<ProductProfile> {
    return (await this.ctx.storage.get<ProductProfile>("vantage:profile")) ?? { keywords: [] };
  }

  async setProfile(profile: ProductProfile): Promise<void> {
    await this.ctx.storage.put("vantage:profile", profile);
  }

  private scorer(): RankedScorerNamespace {
    const scorer = this.env.FIVE_SIGNAL_SCORER;
    if (!scorer) {
      throw new Error(
        "Scan is inert: FIVE_SIGNAL_SCORER Durable Object binding is awaiting Liam's approval.",
      );
    }
    return scorer;
  }

  async runScan(request: ScanRequest): Promise<ScanResult> {
    if (request.workspaceId !== this.workspaceId) {
      throw new Error("A collector DO can only run scans for its own workspace.");
    }
    const namespace = this.scorer();
    const scorer = namespace.get(namespace.idFromName(this.workspaceId));
    return runScan(request, {
      runs: this.runs,
      cursors: this.cursors,
      profile: await this.getProfile(),
      scoreBatch: (conversations, profile, operationId, context) =>
        scorer.scoreBatch([...conversations], profile, operationId, {
          workspaceId: context.workspaceId,
          sourceId: context.sourceId,
          now: context.now,
        }),
      collectorDeps: {
        gate: createDurableApprovalGate({
          store: this.approvals,
          operationId: request.operationId,
        }),
        env: adapterEnv(this.env as Record<string, unknown>),
      },
    });
  }

  async listRanked(limit: number | null = 50) {
    const namespace = this.scorer();
    return namespace.get(namespace.idFromName(this.workspaceId)).listRanked(limit);
  }

}
