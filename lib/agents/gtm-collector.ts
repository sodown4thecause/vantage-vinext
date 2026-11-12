import { obj, str } from "@earendil-works/pi-schema";
import type { Registry } from "@earendil-works/pi-durable";
import { createDurableApprovalGate } from "@/lib/agents/approvals";
import { FeatureAgent } from "@/lib/agents/feature-agent";
import { runScan } from "@/lib/agents/scan";
import type { ScanQueueMessage, ScanRequest, ScanResult } from "@/lib/agents/types";
import { createNeonGeoProvenanceStore } from "@/lib/geo/provenance/neon";
import type { AdapterEnv } from "@/lib/env";
import type { ProductProfile } from "@/lib/scoring/five-signals";

/**
 * `GtmCollectorAgent` — Slice 7's scan-agent prototype (issue #7, ADR
 * Section 1). One DO per workspace. PiHarness owns the turn loop; the
 * deterministic collect → score → store pipeline lives in lib/agents/scan.ts
 * so it is testable without a Workers pool.
 *
 * Entry points (channel parity: queue, RPC/chat and cron all call the same
 * `runScan` with the same idempotent operationId):
 * - `queue()` — first-scan queue handoff: producers enqueue `{ agentId, scan }`
 *   with the DO id; the queue message id doubles as the scan operationId.
 * - `runScan()` — typed DO RPC for the orchestrator / MCP / webhook surfaces.
 * - Pi tool `run_scan` — the conversational surface; `replay: "unsafe"`
 *   because collectors spend metered provider budget. Every metered call is
 *   durably approval-gated before it runs; Pi itself has no approvals step.
 *
 * Scheduling: hourly/daily cron arrives via a Worker cron trigger (listed in
 * the rule-2 checkpoint, NOT created here) which calls `runScan` with a
 * deterministic operationId like `cron:<workspace>:<hour>`, so overlapping
 * triggers replay instead of double-spending.
 */

function adapterEnv(env: Record<string, unknown>): AdapterEnv {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

export class GtmCollectorAgent extends FeatureAgent {
  readonly agentName = "GtmCollectorAgent";

  protected registerExtensions(registry: Registry): void {
    const agent = this;
    registry.install({
      name: "gtm-collector",
      sections: [
        {
          key: "preamble",
          tag: false,
          render: () =>
            "You are Vantage's GTM collector. You run scheduled scans over dev forums and X, " +
            "and every collected thread is scored on fit, intent, evidence, momentum and timing. " +
            "You never post replies and never run metered provider calls without an approved " +
            "durable approval record. When a scan is approval-blocked, report the pending " +
            "approval id and its cost estimate instead of retrying.",
        },
      ],
      tools: [
        {
          name: "run_scan",
          description:
            "Run a scan over the workspace's configured sources and store five-signal-ranked " +
            "conversations. Idempotent by operationId. Metered sources require prior approval.",
          parameters: obj({
            operationId: str(),
            queries: str(),
          }),
          // Spends metered provider budget: Pi must never replay it after a
          // crash; our approval gate consumes approvals exactly once.
          replay: "unsafe",
          async execute({ operationId, queries }) {
            const result = await agent.runScan({
              workspaceId: agent.workspaceId,
              operationId,
              sources: [{
                collector: "firecrawl-forum-sweep",
                sourceId: "forum-sweep",
                config: { queries: queries.split(",").map((q: string) => q.trim()).filter(Boolean) },
              }],
            });
            return {
              output: [{
                type: "text",
                text: JSON.stringify({
                  collected: result.collected, scored: result.scored,
                  partial: result.partial, failures: result.failures,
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

  /** URL-onboarding output lands here; scans score against it. */
  async setProfile(profile: ProductProfile): Promise<void> {
    await this.ctx.storage.put("vantage:profile", profile);
  }

  async runScan(request: ScanRequest): Promise<ScanResult> {
    return runScan(request, {
      conversations: this.conversations,
      runs: this.runs,
      profile: await this.getProfile(),
      // Evidence goes to Neon when a database is configured; memory-mode runs
      // and tests stay store-free.
      ...(process.env.DATABASE_URL || process.env.TEST_DATABASE_URL
        ? { geoProvenance: createNeonGeoProvenanceStore() }
        : {}),
      collectorDeps: {
        gate: createDurableApprovalGate({
          store: this.approvals,
          operationId: request.operationId,
        }),
        env: adapterEnv(this.env as Record<string, unknown>),
      },
    });
  }

  /** First-scan queue consumer (binding listed in the PR; not created here). */
  async queue(batch: MessageBatch<ScanQueueMessage>): Promise<void> {
    for (const message of batch.messages) {
      const scan = message.body.scan;
      try {
        await this.runScan({ ...scan, operationId: scan.operationId || message.id });
        message.ack();
      } catch (error) {
        // Paid-call denial already surfaced as a partial scan result; reaching
        // here means a real failure worth a queue retry (idempotent replay).
        console.error(`Scan failed for ${message.body.agentId}`, error);
        message.retry();
      }
    }
  }

  async listRanked(limit = 50) {
    return this.conversations.listRanked(limit);
  }
}
