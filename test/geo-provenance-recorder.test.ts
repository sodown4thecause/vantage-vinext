import { describe, expect, it } from "vitest";
import { createMemoryGeoProvenanceStore } from "@/lib/geo/provenance/memory";
import { recordScanProvenance } from "@/lib/geo/provenance/recorder";

describe("geo provenance recorder", () => {
  it("records best-effort observations and never throws on sparse input", async () => {
    const store = createMemoryGeoProvenanceStore();
    await expect(
      recordScanProvenance({
        store,
        workspaceId: "w1",
        operationId: "op1",
        prompt: "q",
        observations: [{ engine: "x" }],
      }),
    ).resolves.toBeDefined();
    const runs = await store.listRuns("w1");
    expect(runs.length).toBe(1);
    expect(runs[0]?.observations[0]?.engine).toBe("x");
  });
});
