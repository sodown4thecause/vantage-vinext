/** How an engine answer was obtained; never guessed when the collector cannot say. */
export type GeoAccessMode = "api" | "scraped_ui" | "unknown";

export type GeoObservationStatus = "ok" | "error" | "partial" | "skipped";

/** One cited URL/passage. Every field is nullable because engines vary. */
export type GeoCitationRecord = {
  url: string | null;
  domain: string | null;
  title: string | null;
  snippet: string | null;
  position: number | null;
  sourceKind: string | null;
};

/** Persisted observation fields, without citations. */
export type GeoObservationRecord = {
  engine: string;
  accessMode: GeoAccessMode;
  status: GeoObservationStatus;
  model: string | null;
  provider: string | null;
  latencyMs: number | null;
  costUsd: string | null;
  error: string | null;
  rawAnswer: string | null;
  rawAnswerBlobRef: string | null;
  metadata: Record<string, unknown> | null;
};

/** An observation plus its extracted citations, ready for a store write. */
export type NormalizedObservation = GeoObservationRecord & {
  citations: GeoCitationRecord[];
};

/** Tolerant input accepted from collectors; every field may be missing. */
export type GeoObservationInput = {
  engine?: unknown;
  accessMode?: unknown;
  status?: unknown;
  model?: unknown;
  provider?: unknown;
  latencyMs?: unknown;
  costUsd?: unknown;
  error?: unknown;
  rawAnswer?: unknown;
  rawAnswerBlobRef?: unknown;
  metadata?: unknown;
  citations?: unknown;
};

export type NormalizeResult = {
  observation: GeoObservationRecord;
  citations: GeoCitationRecord[];
};

export type GeoRunInput = {
  workspaceId: string;
  operationId: string;
  scanRunId?: string | null;
  prompt: string;
  promptKey?: string;
  persona?: string | null;
  market?: string | null;
  mode?: string | null;
  /**
   * Tolerant collector-shaped inputs. The store normalizes them, so callers do
   * not have to fill every nullable field.
   */
  observations: GeoObservationInput[];
};

export type GeoRecordInput = GeoRunInput;

export type GeoRunRecord = {
  runId: string;
  workspaceId: string;
  scanRunId: string | null;
  operationId: string;
  prompt: string;
  promptKey: string;
  persona: string | null;
  market: string | null;
  mode: string;
  createdAt: string;
  observations: GeoObservationView[];
};

export type GeoObservationView = GeoObservationRecord & {
  observationId: string;
  workspaceId: string;
  runId: string;
  createdAt: string;
  citations: GeoCitationView[];
};

export type GeoCitationView = GeoCitationRecord & {
  citationId: string;
  workspaceId: string;
  observationId: string;
  createdAt: string;
};

export type GeoRecordResult = {
  runId: string;
  observationIds: string[];
};
