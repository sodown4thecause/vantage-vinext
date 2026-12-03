import { describe, expect, it, vi } from "vitest";
import {
  createResearchPlan,
  executeResearchPlan,
  type ResearchConnector,
  type ResearchObservation,
} from "@/lib/workflows/research-plan";

const workspaceId = "a3a819a1-2813-4c94-a0f3-876fcfeaf17d";
const operationId = "visibility:run-1";
const question = "Where do buyers find our competitor instead of us?";

function plan(capabilities: string[]) {
  return createResearchPlan({ workspaceId, operationId, question, site: "example.com", market: "US", capabilities });
}

function observation(label: string): ResearchObservation {
  return { summary: label, sourceUrl: "https://example.com/source", observedAt: "2026-12-02T00:00:00Z" };
}

function connector(provider: ResearchConnector["provider"], paid = false): ResearchConnector {
  return {
    provider,
    estimateUsd: vi.fn(async () => paid ? 0.02 : null),
    run: vi.fn(async () => ({ observations: [observation(provider)], costUsd: paid ? 0.02 : undefined })),
  };
}

const paidGate = vi.fn(async (_call, work) => (await work()).value);

describe("bounded research planning", () => {
  it("composes five capabilities across local evidence, GSC, and DataForSEO without exposing endpoint paths", () => {
    const result = plan([
      "evidence.search", "gsc.queries", "dataforseo.keyword_gap",
      "dataforseo.serp_snapshot", "dataforseo.ai_mentions",
    ]);
    expect(result.steps.map(step => step.provider)).toEqual([
      "workspace", "gsc", "dataforseo", "dataforseo", "dataforseo",
    ]);
    expect(JSON.stringify(result)).not.toContain("/v3/");
  });

  it("rejects unknown, duplicate, overlong, and write-like capabilities", () => {
    expect(() => plan(["dataforseo.api_request"])).toThrow();
    expect(() => plan(["cms.publish"])).toThrow();
    expect(() => plan(["evidence.search", "evidence.search"])).toThrow();
    expect(() => plan(Array(9).fill("evidence.search"))).toThrow();
  });

  it("requires a server-supplied workspace and bounded question", () => {
    expect(() => createResearchPlan({ workspaceId: "", operationId, question, site: "example.com", market: "US", capabilities: ["evidence.search"] })).toThrow();
    expect(() => createResearchPlan({ workspaceId, operationId, question: "x".repeat(501), site: "example.com", market: "US", capabilities: ["evidence.search"] })).toThrow();
  });
});

describe("research execution seam", () => {
  it("combines local and two remote MCP-backed reads with workspace and operation scope", async () => {
    const evidence = connector("workspace");
    const gsc = connector("gsc");
    const dataforseo = connector("dataforseo", true);
    paidGate.mockClear();
    const result = await executeResearchPlan(plan(["evidence.search", "gsc.queries", "dataforseo.serp_snapshot"]), {
      workspaceId,
      connections: ["gsc", "dataforseo"],
      connectors: [evidence, gsc, dataforseo],
      paidGate,
    });
    expect(result.status).toBe("complete");
    expect(result.steps).toHaveLength(3);
    expect(result.steps.flatMap(step => step.observations)).toHaveLength(3);
    expect(paidGate).toHaveBeenCalledTimes(1);
    expect(dataforseo.run).toHaveBeenCalledWith(expect.objectContaining({ workspaceId, operationId, capability: "dataforseo.serp_snapshot" }));
  });

  it("fails before any provider work when paid execution lacks a real gate", async () => {
    const evidence = connector("workspace");
    const dataforseo = connector("dataforseo", true);
    await expect(executeResearchPlan(plan(["evidence.search", "dataforseo.serp_snapshot"]), {
      workspaceId, connections: ["dataforseo"], connectors: [evidence, dataforseo],
    })).rejects.toThrow("paid_gate_required");
    expect(evidence.run).not.toHaveBeenCalled();
    expect(dataforseo.run).not.toHaveBeenCalled();
  });

  it("refuses a mismatched workspace, missing connection, and tampered plan before execution", async () => {
    const dataforseo = connector("dataforseo", true);
    const base = plan(["dataforseo.serp_snapshot"]);
    await expect(executeResearchPlan(base, { workspaceId: crypto.randomUUID(), connections: ["dataforseo"], connectors: [dataforseo], paidGate })).rejects.toThrow("workspace_mismatch");
    await expect(executeResearchPlan(base, { workspaceId, connections: [], connectors: [dataforseo], paidGate })).rejects.toThrow("connection_required");
    await expect(executeResearchPlan({ ...base, steps: [{ ...base.steps[0]!, provider: "workspace" }] }, { workspaceId, connections: ["dataforseo"], connectors: [dataforseo], paidGate })).rejects.toThrow();
    expect(dataforseo.run).not.toHaveBeenCalled();
  });

  it("rejects unknown estimates and stops on paid denial without retrying", async () => {
    const remote = connector("dataforseo", true);
    vi.mocked(remote.estimateUsd).mockResolvedValueOnce(null);
    await expect(executeResearchPlan(plan(["dataforseo.serp_snapshot"]), { workspaceId, connections: ["dataforseo"], connectors: [remote], paidGate })).rejects.toThrow("estimate_required");
    const deny = vi.fn(async () => { throw new Error("budget_denied"); });
    await expect(executeResearchPlan(plan(["dataforseo.serp_snapshot", "dataforseo.ai_mentions"]), { workspaceId, connections: ["dataforseo"], connectors: [remote], paidGate: deny })).rejects.toThrow("budget_denied");
    expect(remote.run).not.toHaveBeenCalled();
    expect(deny).toHaveBeenCalledTimes(1);
  });

  it("continues after a paid connector failure without swallowing a gate denial", async () => {
    const remote = connector("dataforseo", true);
    const evidence = connector("workspace");
    vi.mocked(remote.run).mockRejectedValueOnce(new Error("private provider error"));
    const result = await executeResearchPlan(plan(["dataforseo.serp_snapshot", "evidence.search"]), {
      workspaceId, connections: ["dataforseo"], connectors: [remote, evidence], paidGate,
    });
    expect(result.status).toBe("partial");
    expect(result.steps[0]).toMatchObject({ status: "failed", observations: [] });
    expect(result.steps[1]?.status).toBe("complete");
    expect(JSON.stringify(result)).not.toContain("private provider error");
  });

  it("bounds provider output and reports partial failure without inventing observations", async () => {
    const evidence = connector("workspace");
    const gsc = connector("gsc");
    vi.mocked(evidence.run).mockResolvedValueOnce({ observations: Array(30).fill(observation("x".repeat(600))) });
    vi.mocked(gsc.run).mockRejectedValueOnce(new Error("private provider error"));
    const result = await executeResearchPlan(plan(["evidence.search", "gsc.queries"]), {
      workspaceId, connections: ["gsc"], connectors: [evidence, gsc],
    });
    expect(result.status).toBe("partial");
    expect(result.steps[0]?.observations).toHaveLength(8);
    expect(result.steps[0]?.observations[0]?.summary).toHaveLength(400);
    expect(result.steps[1]).toMatchObject({ status: "failed", observations: [] });
    expect(JSON.stringify(result)).not.toContain("private provider error");
  });

  it("marks only the step failed on malformed or credentialed remote observations instead of crashing the plan", async () => {
    const remote = connector("dataforseo", true);
    const evidence = connector("workspace");
    vi.mocked(remote.run).mockResolvedValueOnce({
      observations: [{ summary: "leaked", sourceUrl: "https://user:secret@example.com/a", observedAt: "2026-12-02T00:00:00Z" }],
    });
    const result = await executeResearchPlan(plan(["dataforseo.serp_snapshot", "evidence.search"]), {
      workspaceId, connections: ["dataforseo"], connectors: [remote, evidence], paidGate,
    });
    expect(result.status).toBe("partial");
    expect(result.steps[0]).toMatchObject({ status: "failed", observations: [] });
    expect(result.steps[1]?.status).toBe("complete");
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("reports status 'failed' when every step fails and rejects malformed site hostnames", async () => {
    expect(() => createResearchPlan({
      workspaceId, operationId, question, site: "..example.com", market: "US", capabilities: ["evidence.search"],
    })).toThrow();
    const evidence = connector("workspace");
    vi.mocked(evidence.run).mockRejectedValueOnce(new Error("down"));
    const result = await executeResearchPlan(plan(["evidence.search"]), {
      workspaceId, connections: [], connectors: [evidence],
    });
    expect(result.status).toBe("failed");
    expect(result.steps[0]).toMatchObject({ status: "failed", observations: [] });
  });
});
