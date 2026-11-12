import { describe, expect, it } from "vitest";
import { createMemoryGeoProvenanceStore } from "@/lib/geo/provenance/memory";

const input = {
  workspaceId: "w1",
  operationId: "op1",
  prompt: "q",
  promptKey: "q",
  observations: [
    {
      engine: "chatgpt",
      accessMode: "api" as const,
      status: "ok" as const,
      rawAnswer: "a",
      citations: [{ url: "https://x.test", domain: "x.test" }],
    },
  ],
};

describe("memory geo provenance", () => {
  it("records and replays idempotently per operation/prompt/engine", async () => {
    const store = createMemoryGeoProvenanceStore();
    const a = await store.record(input);
    const b = await store.record(input);
    expect(a.runId).toBe(b.runId);
    const run = await store.getRun("w1", a.runId);
    expect(run?.observations).toHaveLength(1);
    expect(run?.observations[0].citations).toHaveLength(1);
  });

  it("scopes reads to the owning workspace", async () => {
    const store = createMemoryGeoProvenanceStore();
    const { runId } = await store.record(input);
    expect(await store.getRun("w2", runId)).toBeNull();
    expect(await store.listRuns("w2")).toEqual([]);
  });

  it("lists runs for a workspace with operation filtering", async () => {
    const store = createMemoryGeoProvenanceStore();
    await store.record(input);
    await store.record({ ...input, operationId: "op2", prompt: "other", promptKey: "other" });
    expect(await store.listRuns("w1")).toHaveLength(2);
    expect(await store.listRuns("w1", { operationId: "op2" })).toHaveLength(1);
  });
});
