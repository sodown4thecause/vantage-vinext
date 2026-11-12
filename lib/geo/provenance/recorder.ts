import { normalizeObservation } from "./normalize";
import type { GeoProvenanceStore } from "./repository";
import type { GeoObservationInput, GeoRecordResult } from "./types";

export type RecordScanProvenanceInput = {
  store: GeoProvenanceStore;
  workspaceId: string;
  operationId: string;
  prompt: string;
  promptKey?: string;
  scanRunId?: string | null;
  persona?: string | null;
  market?: string | null;
  mode?: string | null;
  observations: GeoObservationInput[];
};

/**
 * Map best-effort scan evidence into a provenance run. Sparse observations are
 * normalized, never rejected; a store failure is the caller's to log, because a
 * provenance outage must not fail the scan that produced the evidence.
 */
export async function recordScanProvenance(
  input: RecordScanProvenanceInput,
): Promise<GeoRecordResult> {
  const { store, observations, ...run } = input;
  return store.record({
    ...run,
    observations: observations.map(raw => {
      const { observation, citations } = normalizeObservation(raw);
      return { ...observation, citations };
    }),
  });
}
