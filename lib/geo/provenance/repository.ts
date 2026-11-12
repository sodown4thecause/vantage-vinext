import type {
  GeoObservationView,
  GeoRecordInput,
  GeoRecordResult,
  GeoRunRecord,
} from "./types";

export type GeoProvenanceListOptions = {
  limit?: number;
  operationId?: string;
};

/**
 * Workspace-scoped, idempotent store for GEO run evidence.
 *
 * Implementations must scope every read by `workspaceId` and upsert on
 * `(workspaceId, operationId, promptKey)` for runs and `(runId, engine)` for
 * observations, so queue/collector retries cannot duplicate evidence.
 */
export interface GeoProvenanceStore {
  record(input: GeoRecordInput): Promise<GeoRecordResult>;
  listRuns(
    workspaceId: string,
    opts?: GeoProvenanceListOptions,
  ): Promise<GeoRunRecord[]>;
  getRun(workspaceId: string, runId: string): Promise<GeoRunRecord | null>;
}

export type { GeoObservationView };
