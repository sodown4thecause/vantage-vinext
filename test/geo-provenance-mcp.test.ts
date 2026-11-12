import { describe, expect, it } from "vitest";

import { AGENT_READ_SCOPE } from "@/lib/agent/config";
import type { McpContext } from "@/lib/agent/mcp/protocol";
import { agentTools } from "@/lib/agent/mcp/tools";
import { createMemoryGeoProvenanceStore } from "@/lib/geo/provenance/memory";

const ctx = (workspaceId: string): McpContext => ({
  workspaceId,
  userId: "user-1",
  scopes: [AGENT_READ_SCOPE],
});

function geoStore() {
  return createMemoryGeoProvenanceStore();
}

type Store = ReturnType<typeof geoStore>;

function tool(store: Store) {
  const found = agentTools({ geoProvenance: store }).find(
    candidate => candidate.name === "get_geo_provenance",
  );
  if (!found) throw new Error("no tool named get_geo_provenance");
  return found;
}

async function seed(store: Store, workspaceId: string, operationId: string, engine: string) {
  return store.record({
    workspaceId,
    operationId,
    prompt: `prompt ${operationId}`,
    observations: [
      {
        engine,
        accessMode: "api",
        status: "ok",
        citations: [{ url: "https://x.test/a", title: "A" }],
      },
    ],
  });
}

describe("get_geo_provenance", () => {
  it("is a read-scoped, workspace-scoped read tool", async () => {
    const store = geoStore();
    const t = tool(store);
    expect(t.requiredScope).toBe(AGENT_READ_SCOPE);

    const { runId } = await seed(store, "w1", "op-1", "chatgpt");
    await seed(store, "w2", "op-2", "perplexity");

    const listed = (await t.run({}, ctx("w1"))) as {
      runs: Array<{ runId: string; observations: Array<{ citations: unknown[] }> }>;
    };
    expect(listed.runs.map(run => run.runId)).toEqual([runId]);
    expect(listed.runs[0]?.observations[0]?.citations).toHaveLength(1);

    const one = (await t.run({ runId }, ctx("w1"))) as {
      run: { runId: string } | null;
    };
    expect(one.run?.runId).toBe(runId);
  });

  it("returns no run for another workspace or an unknown id", async () => {
    const store = geoStore();
    const t = tool(store);
    const { runId } = await seed(store, "w1", "op-1", "chatgpt");

    const foreign = (await t.run({ runId }, ctx("w2"))) as { run: unknown };
    expect(foreign.run).toBeNull();

    const missing = (await t.run({ runId: crypto.randomUUID() }, ctx("w1"))) as {
      run: unknown;
    };
    expect(missing.run).toBeNull();
  });

  it("filters by operationId and clamps the limit", async () => {
    const store = geoStore();
    const t = tool(store);
    await seed(store, "w1", "op-1", "chatgpt");
    await seed(store, "w1", "op-2", "perplexity");

    const filtered = (await t.run({ operationId: "op-2" }, ctx("w1"))) as {
      runs: Array<{ operationId: string }>;
    };
    expect(filtered.runs.map(run => run.operationId)).toEqual(["op-2"]);

    const clamped = (await t.run({ limit: 999 }, ctx("w1"))) as { runs: unknown[] };
    expect(clamped.runs).toHaveLength(2);
  });
});
