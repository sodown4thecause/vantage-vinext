import { memoryBackend } from "@/lib/workspace/access";

import { createMemoryGeoProvenanceStore } from "./memory";
import { createNeonGeoProvenanceStore } from "./neon";
import type { GeoProvenanceStore } from "./repository";

let memory: GeoProvenanceStore | undefined;

const unavailable: GeoProvenanceStore = {
  async record() {
    throw new Error("Geo provenance backend is not configured");
  },
  async listRuns() {
    throw new Error("Geo provenance backend is not configured");
  },
  async getRun() {
    throw new Error("Geo provenance backend is not configured");
  },
};

/**
 * Same selection rule as the scan service: memory only when explicitly asked,
 * Neon whenever a database is configured, otherwise fail closed rather than
 * inventing provenance.
 */
export function getGeoProvenanceService(): GeoProvenanceStore {
  if (memoryBackend()) return (memory ??= createMemoryGeoProvenanceStore());
  if (process.env.DATABASE_URL || process.env.TEST_DATABASE_URL) {
    return createNeonGeoProvenanceStore();
  }
  return unavailable;
}

/** Test-only: clear the memory singleton between suites. */
export function resetGeoProvenanceService(): void {
  memory = undefined;
}
