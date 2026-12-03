import type { Registry } from "@earendil-works/pi-durable";
import { FeatureAgent } from "@/lib/agents/feature-agent";
import type { ScanRequest, ScanResult, ScanSource } from "@/lib/agents/types";
import { ledgerTopic } from "@/lib/ledger/types";
import { recommendContentAsync, replayContentRecommendationAsync } from "@/lib/workflows/content-ledger";
import {
  isWorkflowKey,
  routeWorkflowStart,
  type WorkflowDispatch,
  type WorkflowStartResult,
} from "@/lib/workflows/catalog";

/**
 * `WorkspaceOrchestratorAgent` (ADR Sections 1 + 3): one foreground
 * orchestrator DO per root conversation. Feature agents are driven through
 * explicit typed DO RPC (`GtmCollectorAgent.runScan`, …) — per the ADR, the
 * Agents SDK's `agentTool()`/`runAgentTool()` helpers currently document
 * Think/AIChatAgent, not PiHarness, so we do NOT claim agents-as-tools
 * support until that spike passes. Child session timelines stream to the
 * console through each child's own `/session/watch` WebSocket; the detached
 * milestone bridge is the shared `vantage_runs` table.
 *
 * The three workflow entry points (lib/workflows/catalog.ts) land here as
 * `startWorkflow`: deterministic routing over the shared catalog, a durable
 * idempotent run record, and an awaited typed-RPC dispatch to the collector
 * for the live GTM workflow. No model call — routing is deterministic, so
 * this runs at zero provider spend and without the AI binding. The DO stays
 * unbound in cloudflare.config.ts until Liam's rule-2 checkpoint; the
 * workerd lane (test/workers/orchestrator.test.ts) binds it test-only.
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

  /**
   * Typed RPC entry for the three workflow chips (lib/workflows/catalog.ts):
   * validate → record a durable, idempotent run → dispatch the live workflow
   * to its owning feature agent over typed DO RPC. Idempotent by operationId:
   * a replay returns the recorded outcome without re-dispatching, and the
   * collector's own run store replays the scan if this DO died mid-dispatch.
   */
  async startWorkflow(input: {
    workspaceId: string;
    workflow: string;
    /** Required for the live GTM path; the caller (route/queue/cron) assembles sources. */
    sources?: readonly ScanSource[];
    topic?: string;
    operationId?: string;
  }): Promise<WorkflowStartResult & { operationId: string }> {
    const operationId =
      input.operationId ?? `workflow:${input.workflow}:${crypto.randomUUID()}`;

    // Idempotent replay: a routed outcome recorded for this operationId is
    // returned as-is; re-starting is a new operationId by contract.
    const existing = this.runs.getRun(operationId);
    if (existing && existing.workspaceId !== input.workspaceId) {
      return { ok: false, error: "operation_conflict", operationId };
    }
    const routed = existing?.milestones.find(m => m.key === "workflow:routed");
    if (routed) {
      const detail = routed.detail as {
        outcome?: WorkflowStartResult;
        content?: { sourceId?: string; decisionId?: string };
      };
      if (detail.content) {
        return {
          ok: true,
          workflow: "content",
          outcome: "recommended",
          recommendation: await replayContentRecommendationAsync(input.workspaceId, detail.content),
          operationId,
        };
      }
      const recorded = detail.outcome;
      if (recorded) return { ...recorded, operationId };
    }

    if (!isWorkflowKey(input.workflow)) {
      return { ok: false, error: "invalid_workflow", operationId };
    }
    const topic = ledgerTopic.optional().safeParse(input.topic);
    if (!topic.success) return { ok: false, error: "invalid_request", operationId };

    this.runs.beginRun({
      operationId,
      agent: this.agentName,
      workspaceId: input.workspaceId,
      status: "running",
      startedAt: new Date().toISOString(),
      milestones: [],
    });

    let outcome: WorkflowStartResult;
    try {
      outcome = await routeWorkflowStart({ ...input, topic: topic.data }, {
        startFirstScan: workspaceId => this.dispatchGtmScan(operationId, workspaceId, input.sources),
        recommendContent: recommendContentAsync,
      });
    } catch (error) {
      // The dispatch itself failed; the run row must not stay "running".
      this.runs.finishRun(
        operationId,
        "failed",
        new Date().toISOString(),
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }

    const at = new Date().toISOString();
    this.runs.addMilestone(operationId, {
      key: "workflow:routed",
      at,
      detail: outcome.ok && outcome.outcome === "recommended"
        ? { content: {
            sourceId: outcome.recommendation.provenance[0]?.ledgerEntryId,
            decisionId: outcome.recommendation.decisionId,
          } }
        : { outcome },
    });
    this.runs.finishRun(operationId, outcome.ok ? "done" : "failed", at);
    return { ...outcome, operationId };
  }

  /** The live GTM path: awaited typed-RPC dispatch to the collector DO. */
  private async dispatchGtmScan(
    operationId: string,
    workspaceId: string,
    sources: readonly ScanSource[] | undefined,
  ): ReturnType<WorkflowDispatch["startFirstScan"]> {
    if (!sources || sources.length === 0) {
      return { ok: false, error: "scan_sources_required" };
    }
    const collectors = this.collectorNamespace();
    if (!collectors) {
      // Fail closed, never a silent skip: without the binding there is no
      // dispatch (cloudflare.config.ts declares no DO bindings yet — rule 2).
      return { ok: false, error: "collector_unavailable" };
    }
    const collector = collectors.get(collectors.idFromName(workspaceId));
    const scan = await collector.runScan({
      workspaceId,
      operationId,
      sources: [...sources],
    });
    this.runs.addMilestone(operationId, {
      key: "scan:completed",
      at: new Date().toISOString(),
      detail: {
        collected: scan.collected,
        scored: scan.scored,
        partial: scan.partial,
        failures: scan.failures.length,
      },
    });
    return {
      ok: true,
      workflow: "gtm",
      outcome: "dispatched",
      action: "first-scan",
      scan: { status: scan.partial ? "partial" : "done" },
    };
  }

  /** The GTM collector namespace from env; absent until the rule-2 binding lands. */
  private collectorNamespace(): CollectorNamespace | undefined {
    const namespace = (this.env as Record<string, unknown>)["GTM_COLLECTOR"];
    return typeof namespace === "object" && namespace !== null
      ? (namespace as CollectorNamespace)
      : undefined;
  }
}
