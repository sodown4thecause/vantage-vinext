import { env as workersEnv, evictDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { GtmCollectorAgent } from "@/lib/agents/gtm-collector";
import type { WorkspaceOrchestratorAgent } from "@/lib/agents/orchestrator";
import type { ScanSource } from "@/lib/agents/types";

/**
 * WorkspaceOrchestratorAgent.startWorkflow — the typed-RPC workflow entry the
 * composer chips stand for. Bound test-only here (production DO bindings are
 * the rule-2 checkpoint, per the lane's entry comment). Proves the ADR claim
 * end to end: chip → orchestrator run record → typed DO RPC dispatch to
 * GtmCollectorAgent → fixture scan → durable, idempotent outcomes.
 */
const env = workersEnv as unknown as {
  WORKSPACE_ORCHESTRATOR: DurableObjectNamespace<WorkspaceOrchestratorAgent>;
  GTM_COLLECTOR: DurableObjectNamespace<GtmCollectorAgent>;
};

/** Zero-cost offline source (lib/collectors/fixture-watchlist.ts). */
const FIXTURE_SOURCE: ScanSource[] = [
  { collector: "fixture-watchlist", sourceId: "watchlist-fixture", config: {} },
];

function orchestrator(name: string) {
  return env.WORKSPACE_ORCHESTRATOR.get(
    env.WORKSPACE_ORCHESTRATOR.idFromName(name),
  );
}

describe("WorkspaceOrchestratorAgent.startWorkflow", () => {
  it("routes the GTM workflow to the collector over typed DO RPC and records the run", async () => {
    const stub = orchestrator("ws-orch-1");
    const result = await stub.startWorkflow({
      workspaceId: "ws-orch-1",
      workflow: "gtm",
      operationId: "op-orch-1",
      sources: FIXTURE_SOURCE,
    });
    if (!result.ok || result.outcome !== "dispatched") {
      throw new Error(`expected a dispatched outcome, got ${JSON.stringify(result)}`);
    }
    expect(result.workflow).toBe("gtm");
    expect(result.action).toBe("first-scan");
    expect(result.operationId).toBe("op-orch-1");
    expect(result.scan.status).toBe("done");

    // The dispatch was real: the collector DO ranked the fixture threads.
    const collector = env.GTM_COLLECTOR.get(env.GTM_COLLECTOR.idFromName("ws-orch-1"));
    expect((await collector.listRanked(10)).length).toBeGreaterThan(0);
  });

  it("replays a recorded start idempotently instead of re-dispatching", async () => {
    const stub = orchestrator("ws-orch-1");
    const first = await stub.startWorkflow({
      workspaceId: "ws-orch-1",
      workflow: "gtm",
      operationId: "op-orch-replay",
      sources: FIXTURE_SOURCE,
    });
    expect(first.ok).toBe(true);

    const replay = await stub.startWorkflow({
      workspaceId: "ws-orch-1",
      workflow: "gtm",
      operationId: "op-orch-replay",
      sources: FIXTURE_SOURCE,
    });
    expect(replay).toEqual(first);
  });

  it.each(["visibility"] as const)(
    "records an honest pending-specialist outcome for %s",
    async (workflow) => {
      const stub = orchestrator("ws-orch-2");
      const result = await stub.startWorkflow({
        workspaceId: "ws-orch-2",
        workflow,
        operationId: `op-${workflow}`,
      });
      if (!result.ok || result.outcome !== "pending_specialist") {
        throw new Error(`expected pending_specialist, got ${JSON.stringify(result)}`);
      }
      expect(result.workflow).toBe(workflow);
      expect(result.note.trim().length).toBeGreaterThan(0);
    },
  );

  it("fails closed on invalid keys and missing scan sources", async () => {
    const stub = orchestrator("ws-orch-3");
    const invalid = await stub.startWorkflow({
      workspaceId: "ws-orch-3",
      workflow: "vibes",
      operationId: "op-invalid",
    });
    expect(invalid).toEqual({ ok: false, error: "invalid_workflow", operationId: "op-invalid" });

    const noSources = await stub.startWorkflow({
      workspaceId: "ws-orch-3",
      workflow: "gtm",
      operationId: "op-no-sources",
    });
    expect(noSources).toEqual({
      ok: false,
      error: "scan_sources_required",
      operationId: "op-no-sources",
    });
  });

  it("keeps recorded workflow outcomes across eviction (SQLite run store)", async () => {
    const stub = orchestrator("ws-orch-evict");
    const first = await stub.startWorkflow({
      workspaceId: "ws-orch-evict",
      workflow: "visibility",
      operationId: "op-evict-1",
    });
    expect(first).toMatchObject({ ok: true, outcome: "pending_specialist" });

    await evictDurableObject(stub);

    const replay = await stub.startWorkflow({
      workspaceId: "ws-orch-evict",
      workflow: "visibility",
      operationId: "op-evict-1",
    });
    expect(replay).toEqual(first);
  });
});

describe("Door 3 over typed RPC", () => {
  it("returns and replays a recommendation for the owning workspace", async () => {
    const stub = orchestrator("ws-content");
    const input = { workspaceId: "ws-content", workflow: "content", operationId: "op-content", topic: "Release notes" };
    const result = await stub.startWorkflow(input);
    expect(result).toMatchObject({
      ok: true, workflow: "content", outcome: "recommended",
      recommendation: { action: "baseline", provenance: [] },
    });
    await evictDurableObject(stub);
    expect(await stub.startWorkflow(input)).toEqual(result);
    expect(await stub.startWorkflow({ ...input, workspaceId: "other-workspace" }))
      .toEqual({ ok: false, error: "operation_conflict", operationId: "op-content" });
  });
});
