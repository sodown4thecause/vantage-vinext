import { describe, expect, it } from "vitest";
import { geoCitations, geoObservations, geoRuns } from "@/lib/db/schema";

describe("geo provenance schema", () => {
  it("exports provenance tables with required columns", () => {
    expect(geoRuns.workspaceId).toBeDefined();
    expect(geoRuns.operationId).toBeDefined();
    expect(geoObservations.engine).toBeDefined();
    expect(geoObservations.accessMode).toBeDefined();
    expect(geoObservations.rawAnswer).toBeDefined();
    expect(geoCitations.observationId).toBeDefined();
    expect(geoCitations.url).toBeDefined();
  });
});
