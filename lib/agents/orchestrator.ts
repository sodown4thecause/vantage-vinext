import type { Registry } from "@earendil-works/pi-durable";
import { FeatureAgent } from "@/lib/agents/feature-agent";
import type { ScanRequest, ScanResult } from "@/lib/agents/types";

/**
 * `WorkspaceOrchestratorAgent` stub (ADR Sections 1 + 3): one foreground
 * orchestrator DO per root conversation. Feature agents are driven through
 * explicit typed DO RPC (`GtmCollectorAgent.runScan`, …) — per the ADR, the
 * Agents SDK's `agentTool()`/`runAgentTool()` helpers currently document
 * Think/AIChatAgent, not PiHarness, so we do NOT claim agents-as-tools
 * support until that spike passes. Child session timelines stream to the
 * console through each child's own `/session/watch` WebSocket; the detached
 * milestone bridge is the shared `vantage_runs` table.
 */

/** Structural DO namespace — real bindings land after Liam's checkpoint. */
export type CollectorNamespace = {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): { runScan(scan: ScanRequest): Promise<ScanResult> };
};

export class WorkspaceOrchestratorAgent extends FeatureAgent {
  readonly agentName = "WorkspaceOrchestratorAgent";

  protected registerExtensions(registry: Registry): void {
    registry.install({
      name: "workspace-orchestrator",
      sections: [
        {
          key: "preamble",
          tag: false,
          render: () =>
            "You are Vantage's workspace orchestrator. You drive the feature agents " +
            "(GTM collection and scoring, SEO/GEO research, content drafting) as your tools, " +
            "stream their progress, and never perform their ship-steps yourself: every spend, " +
            "send or publish waits on the owning agent's durable approval.",
        },
      ],
      tools: [],
    });
  }

  /** Conversational entry point: durable submit + wait on the root session. */
  async ask(prompt: string, operationId: string): Promise<string | undefined> {
    await this.submitOperation(prompt, operationId, { kind: "app.user" });
    const result = await this.waitOperation(operationId);
    return result.text;
  }

  /**
   * Detached long scan: hands the scan to the collector DO via typed RPC
   * inside `waitUntil` and returns the operationId immediately as the run
   * handle. Milestones land in the collector's run table (live progress for
   * the console); completion and any retry are idempotent by operationId.
   */
  dispatchScan(collectors: CollectorNamespace, workspaceId: string, scan: ScanRequest) {
    const collector = collectors.get(collectors.idFromName(workspaceId));
    this.ctx.waitUntil(
      collector.runScan(scan).catch(error => {
        console.error(`Detached scan ${scan.operationId} failed`, error);
      }),
    );
    return { operationId: scan.operationId, detached: true };
  }
}
