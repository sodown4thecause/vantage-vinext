/**
 * Privacy-safe evaluation traces (issue #149).
 *
 * Workers Observability stays the primary diagnostics surface and Neon stays
 * canonical. This module is additive, pure and local-only: an allowlist trace
 * schema, an in-memory sink, a non-blocking recorder, local version aggregates
 * and an offline Langfuse-compatible mapping fixture/function.
 *
 * There is no network call, no exporter enabled by default and no telemetry
 * dependency. Every event is rebuilt from allowlisted fields only; thread
 * text, URLs, identities, workspace secrets, evidence, free-form feedback,
 * prompts, nested error messages/causes/metadata and retry payloads are never
 * copied. Langfuse automatic input/output capture is disabled by construction.
 */

export const TRACE_STAGES = [
  "discovery",
  "gate",
  "retrieval",
  "verification",
  "brief",
] as const;
export type TraceStage = (typeof TRACE_STAGES)[number];

/**
 * Aggregate human/scorer outcomes only. Keys are a fixed vocabulary; values
 * are non-negative integer counts, never labels, thread ids or feedback text.
 */
export const REVIEWER_OUTCOME_KEYS = [
  "total",
  "scored",
  "supported",
  "narrowed",
  "contradicted",
  "unverified",
  "abstained",
  "preferred",
  "critical",
  "disagreements",
  "falseSupported",
] as const;
export type ReviewerOutcomeKey = (typeof REVIEWER_OUTCOME_KEYS)[number];
export type AggregateReviewerOutcomes = Partial<Record<ReviewerOutcomeKey, number>>;

export type TraceEvent = {
  operationId: string;
  stage: TraceStage;
  surface: string;
  modelVersion?: string;
  promptVersion?: string;
  decisionCode?: string;
  errorCode?: string;
  retryCount?: number;
  counts?: Record<string, number>;
  latencyMs?: number;
  costUsd?: number;
  reviewerOutcomes?: AggregateReviewerOutcomes;
};

export type TraceDraft = {
  operationId: string;
  stage: TraceStage | string;
  surface: string;
  modelVersion?: unknown;
  promptVersion?: unknown;
  decisionCode?: unknown;
  errorCode?: unknown;
  error?: unknown;
  retryCount?: unknown;
  counts?: unknown;
  latencyMs?: unknown;
  costUsd?: unknown;
  reviewerOutcomes?: unknown;
  [key: string]: unknown;
};

export type TraceValidationErrorCode = "invalid_type" | "invalid_value" | "unknown_field";

export class TraceValidationError extends Error {
  readonly code: TraceValidationErrorCode;
  readonly field: string;

  constructor(code: TraceValidationErrorCode, field: string, message: string) {
    super(message);
    this.name = "TraceValidationError";
    this.code = code;
    this.field = field;
  }
}

const OPAQUE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;
const SURFACE = /^[a-z][a-z0-9_-]{0,31}$/;
const VERSION_TOKEN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const CODE_TOKEN = /^[a-z][a-z0-9_.]{0,47}$/;
const COUNT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const MAX_COUNT_KEYS = 32;
const MAX_RETRIES = 1000;

const ALLOWED_EVENT_FIELDS = [
  "operationId",
  "stage",
  "surface",
  "modelVersion",
  "promptVersion",
  "decisionCode",
  "errorCode",
  "retryCount",
  "counts",
  "latencyMs",
  "costUsd",
  "reviewerOutcomes",
] as const;

const ALLOWED_FIELD_SET = new Set<string>(ALLOWED_EVENT_FIELDS);
const OUTCOME_KEY_SET = new Set<string>(REVIEWER_OUTCOME_KEYS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function isOpaqueId(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_ID.test(value);
}

function isStage(value: unknown): value is TraceStage {
  return typeof value === "string" && (TRACE_STAGES as readonly string[]).includes(value);
}

function isSurface(value: unknown): value is string {
  return typeof value === "string" && SURFACE.test(value);
}

function isVersionToken(value: unknown): value is string {
  return typeof value === "string" && VERSION_TOKEN.test(value);
}

function isCodeToken(value: unknown): value is string {
  return typeof value === "string" && CODE_TOKEN.test(value);
}

/** Generate an opaque, non-identifying operation id for callers that need one. */
export function createOperationId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `op_${uuid.replace(/-/g, "")}`;
  const random = Math.random().toString(16).slice(2).padEnd(24, "0");
  return `op_${Date.now().toString(16)}${random}`;
}

function validCounts(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value);
  const out: Record<string, number> = {};
  let kept = 0;
  for (const [key, count] of entries) {
    if (!COUNT_KEY.test(key) || !isNonNegativeInteger(count)) continue;
    if (kept >= MAX_COUNT_KEYS) break;
    out[key] = count;
    kept += 1;
  }
  return kept > 0 ? out : undefined;
}

function validOutcomes(value: unknown): AggregateReviewerOutcomes | undefined {
  if (!isRecord(value)) return undefined;
  const out: AggregateReviewerOutcomes = {};
  let kept = 0;
  for (const [key, count] of Object.entries(value)) {
    if (!OUTCOME_KEY_SET.has(key) || !isNonNegativeInteger(count)) continue;
    out[key as ReviewerOutcomeKey] = count;
    kept += 1;
  }
  return kept > 0 ? out : undefined;
}

/**
 * A nested error could carry a message, cause, metadata, request headers or a
 * retry payload full of PII. Only a short safe code/name token is propagated;
 * free-form strings, messages and nested causes are never read or copied.
 */
function safeErrorCode(error: unknown): string {
  if (!isRecord(error)) return "error";
  for (const candidate of [error.code, error.name]) {
    if (typeof candidate !== "string") continue;
    const normalized = candidate.toLowerCase();
    if (CODE_TOKEN.test(normalized)) return normalized;
  }
  return "error";
}

function optionalString(
  input: Record<string, unknown>,
  field: "modelVersion" | "promptVersion",
): string | undefined {
  const value = input[field];
  return isVersionToken(value) ? value : undefined;
}

function optionalCode(input: Record<string, unknown>, field: "decisionCode" | "errorCode"): string | undefined {
  const value = input[field];
  return isCodeToken(value) ? value : undefined;
}

function optionalNumber(
  input: Record<string, unknown>,
  field: "latencyMs" | "costUsd",
): number | undefined {
  const value = input[field];
  return isNonNegativeNumber(value) ? value : undefined;
}

function optionalRetryCount(input: Record<string, unknown>): number | undefined {
  const value = input.retryCount;
  return isNonNegativeInteger(value) && value <= MAX_RETRIES ? value : undefined;
}

function buildEvent(
  input: Record<string, unknown>,
  required: { operationId: string; stage: TraceStage; surface: string },
): TraceEvent {
  const event: TraceEvent = {
    operationId: required.operationId,
    stage: required.stage,
    surface: required.surface,
  };

  const modelVersion = optionalString(input, "modelVersion");
  if (modelVersion !== undefined) event.modelVersion = modelVersion;
  const promptVersion = optionalString(input, "promptVersion");
  if (promptVersion !== undefined) event.promptVersion = promptVersion;
  const decisionCode = optionalCode(input, "decisionCode");
  if (decisionCode !== undefined) event.decisionCode = decisionCode;

  let errorCode = optionalCode(input, "errorCode");
  if (errorCode === undefined && input.error !== undefined) {
    errorCode = safeErrorCode(input.error);
  }
  if (errorCode !== undefined) event.errorCode = errorCode;

  const retryCount = optionalRetryCount(input);
  if (retryCount !== undefined) event.retryCount = retryCount;
  const counts = validCounts(input.counts);
  if (counts !== undefined) event.counts = counts;
  const latencyMs = optionalNumber(input, "latencyMs");
  if (latencyMs !== undefined) event.latencyMs = latencyMs;
  const costUsd = optionalNumber(input, "costUsd");
  if (costUsd !== undefined) event.costUsd = costUsd;
  const reviewerOutcomes = validOutcomes(input.reviewerOutcomes);
  if (reviewerOutcomes !== undefined) event.reviewerOutcomes = reviewerOutcomes;

  return event;
}

function strictOptionalToken(
  input: Record<string, unknown>,
  field: "modelVersion" | "promptVersion",
  check: (value: unknown) => value is string,
): string | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (!check(value)) {
    throw new TraceValidationError("invalid_value", field, `invalid ${field}`);
  }
  return value;
}

/**
 * Strict parser: rejects unknown fields and invalid values. Use this at trust
 * boundaries and in tests; the recorder uses the stripping sanitizer so a
 * malformed optional field cannot fail a request.
 */
export function parseTraceEvent(input: unknown): TraceEvent {
  if (!isRecord(input)) {
    throw new TraceValidationError("invalid_type", "event", "event must be an object");
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_FIELD_SET.has(key)) {
      throw new TraceValidationError("unknown_field", key, `unknown field: ${key}`);
    }
  }
  if (!isOpaqueId(input.operationId)) {
    throw new TraceValidationError("invalid_value", "operationId", "operationId must be opaque");
  }
  if (!isStage(input.stage)) {
    throw new TraceValidationError("invalid_value", "stage", "invalid stage");
  }
  if (!isSurface(input.surface)) {
    throw new TraceValidationError("invalid_value", "surface", "invalid surface");
  }

  const modelVersion = strictOptionalToken(input, "modelVersion", isVersionToken);
  const promptVersion = strictOptionalToken(input, "promptVersion", isVersionToken);
  const decisionCode = input.decisionCode;
  if (decisionCode !== undefined && !isCodeToken(decisionCode)) {
    throw new TraceValidationError("invalid_value", "decisionCode", "invalid decisionCode");
  }
  const errorCode = input.errorCode;
  if (errorCode !== undefined && !isCodeToken(errorCode)) {
    throw new TraceValidationError("invalid_value", "errorCode", "invalid errorCode");
  }
  const retryCount = input.retryCount;
  if (
    retryCount !== undefined &&
    !(isNonNegativeInteger(retryCount) && retryCount <= MAX_RETRIES)
  ) {
    throw new TraceValidationError("invalid_value", "retryCount", "invalid retryCount");
  }
  const latencyMs = input.latencyMs;
  if (latencyMs !== undefined && !isNonNegativeNumber(latencyMs)) {
    throw new TraceValidationError("invalid_value", "latencyMs", "invalid latencyMs");
  }
  const costUsd = input.costUsd;
  if (costUsd !== undefined && !isNonNegativeNumber(costUsd)) {
    throw new TraceValidationError("invalid_value", "costUsd", "invalid costUsd");
  }

  if (input.counts !== undefined) {
    if (!isRecord(input.counts)) {
      throw new TraceValidationError("invalid_type", "counts", "counts must be an object");
    }
    if (Object.keys(input.counts).length > MAX_COUNT_KEYS) {
      throw new TraceValidationError("invalid_value", "counts", "too many count keys");
    }
    for (const [key, value] of Object.entries(input.counts)) {
      if (!COUNT_KEY.test(key) || !isNonNegativeInteger(value)) {
        throw new TraceValidationError("invalid_value", "counts", `invalid count: ${key}`);
      }
    }
  }
  if (input.reviewerOutcomes !== undefined) {
    if (!isRecord(input.reviewerOutcomes)) {
      throw new TraceValidationError(
        "invalid_type",
        "reviewerOutcomes",
        "reviewerOutcomes must be an object",
      );
    }
    for (const [key, value] of Object.entries(input.reviewerOutcomes)) {
      if (!OUTCOME_KEY_SET.has(key) || !isNonNegativeInteger(value)) {
        throw new TraceValidationError(
          "invalid_value",
          "reviewerOutcomes",
          `invalid reviewer outcome: ${key}`,
        );
      }
    }
  }

  const event: TraceEvent = {
    operationId: input.operationId,
    stage: input.stage,
    surface: input.surface,
  };
  if (modelVersion !== undefined) event.modelVersion = modelVersion;
  if (promptVersion !== undefined) event.promptVersion = promptVersion;
  if (decisionCode !== undefined) event.decisionCode = decisionCode as string;
  if (errorCode !== undefined) event.errorCode = errorCode as string;
  if (retryCount !== undefined) event.retryCount = retryCount as number;
  if (input.counts !== undefined) event.counts = { ...(input.counts as Record<string, number>) };
  if (latencyMs !== undefined) event.latencyMs = latencyMs as number;
  if (costUsd !== undefined) event.costUsd = costUsd as number;
  if (input.reviewerOutcomes !== undefined) {
    event.reviewerOutcomes = { ...(input.reviewerOutcomes as AggregateReviewerOutcomes) };
  }
  return event;
}

/**
 * Strip anything outside the allowlist and keep only valid allowlisted
 * fields. Returns null when required identity fields are missing or invalid.
 */
export function sanitizeTraceEvent(input: unknown): TraceEvent | null {
  if (!isRecord(input)) return null;
  if (!isOpaqueId(input.operationId)) return null;
  if (!isStage(input.stage)) return null;
  if (!isSurface(input.surface)) return null;
  return buildEvent(input, {
    operationId: input.operationId,
    stage: input.stage,
    surface: input.surface,
  });
}

function cloneEvent(event: TraceEvent): TraceEvent {
  const clone: TraceEvent = {
    operationId: event.operationId,
    stage: event.stage,
    surface: event.surface,
  };
  if (event.modelVersion !== undefined) clone.modelVersion = event.modelVersion;
  if (event.promptVersion !== undefined) clone.promptVersion = event.promptVersion;
  if (event.decisionCode !== undefined) clone.decisionCode = event.decisionCode;
  if (event.errorCode !== undefined) clone.errorCode = event.errorCode;
  if (event.retryCount !== undefined) clone.retryCount = event.retryCount;
  if (event.counts !== undefined) clone.counts = { ...event.counts };
  if (event.latencyMs !== undefined) clone.latencyMs = event.latencyMs;
  if (event.costUsd !== undefined) clone.costUsd = event.costUsd;
  if (event.reviewerOutcomes !== undefined) {
    clone.reviewerOutcomes = { ...event.reviewerOutcomes };
  }
  return clone;
}

export type TraceSink = {
  record(event: TraceEvent): void | Promise<void>;
};

export type MemoryTraceSink = TraceSink & {
  events(): TraceEvent[];
  clear(): void;
  dropped(): number;
};

/**
 * Local-only bounded sink. No network, no persistence, no exporter. `events`
 * returns defensive copies so callers cannot mutate captured traces.
 */
export function createMemoryTraceSink(
  options: { maxEvents?: number } = {},
): MemoryTraceSink {
  const maxEvents = Math.max(0, Math.floor(options.maxEvents ?? 1000));
  const rows: TraceEvent[] = [];
  let droppedCount = 0;

  return {
    record(event) {
      if (rows.length >= maxEvents) {
        droppedCount += 1;
        return;
      }
      rows.push(cloneEvent(event));
    },
    events() {
      return rows.map(cloneEvent);
    },
    clear() {
      rows.length = 0;
      droppedCount = 0;
    },
    dropped() {
      return droppedCount;
    },
  };
}

export type TraceRecorderStats = {
  accepted: number;
  dropped: number;
  duplicates: number;
  sinkErrors: number;
};

export type TraceRecorder = {
  record(draft: unknown): boolean;
  stats(): TraceRecorderStats;
};

/**
 * Non-blocking recorder. With no sink it is a no-op (no exporter by default).
 * Duplicate operationId+stage pairs are idempotent so retries cannot
 * double-count cost. Sink throws/rejections are swallowed and never fail the
 * caller's request; async sinks are not awaited.
 */
export function createTraceRecorder(
  options: { sink?: TraceSink | null; dedupe?: boolean } = {},
): TraceRecorder {
  const sink = options.sink ?? null;
  const dedupe = options.dedupe ?? true;
  const seen = new Set<string>();
  const stats: TraceRecorderStats = {
    accepted: 0,
    dropped: 0,
    duplicates: 0,
    sinkErrors: 0,
  };

  return {
    record(draft) {
      try {
        if (!sink) {
          stats.dropped += 1;
          return false;
        }
        const event = sanitizeTraceEvent(draft);
        if (!event) {
          stats.dropped += 1;
          return false;
        }
        const key = `${event.operationId}\u0000${event.stage}`;
        if (dedupe && seen.has(key)) {
          stats.duplicates += 1;
          return false;
        }
        if (dedupe) seen.add(key);
        stats.accepted += 1;
        try {
          const result = sink.record(cloneEvent(event));
          if (result && typeof (result as Promise<void>).then === "function") {
            void Promise.resolve(result).catch(() => {
              stats.sinkErrors += 1;
            });
          }
        } catch {
          stats.sinkErrors += 1;
        }
        return true;
      } catch {
        stats.dropped += 1;
        return false;
      }
    },
    stats() {
      return { ...stats };
    },
  };
}

export type StageAggregate = {
  events: number;
  latencyMs: number;
  costUsd: number;
  errorEvents: number;
  timeoutEvents: number;
  decisionCodes: Record<string, number>;
  counts: Record<string, number>;
  reviewerOutcomes: AggregateReviewerOutcomes;
};

export type VersionAggregate = {
  modelVersion: string | null;
  promptVersion: string | null;
  operations: number;
  events: number;
  latencyMs: number;
  costUsd: number;
  errorEvents: number;
  timeoutEvents: number;
  decisionCodes: Record<string, number>;
  counts: Record<string, number>;
  reviewerOutcomes: AggregateReviewerOutcomes;
  stages: Partial<Record<TraceStage, StageAggregate>>;
};

export type TraceAggregate = {
  events: number;
  operations: number;
  duplicatesRemoved: number;
  totalLatencyMs: number;
  totalCostUsd: number;
  decisionCodes: Record<string, number>;
  counts: Record<string, number>;
  reviewerOutcomes: AggregateReviewerOutcomes;
  versions: Record<string, VersionAggregate>;
};

function emptyStage(): StageAggregate {
  return {
    events: 0,
    latencyMs: 0,
    costUsd: 0,
    errorEvents: 0,
    timeoutEvents: 0,
    decisionCodes: {},
    counts: {},
    reviewerOutcomes: {},
  };
}

function bump(record: Record<string, number>, key: string, by = 1): void {
  record[key] = (record[key] ?? 0) + by;
}

function addOutcomes(
  target: AggregateReviewerOutcomes,
  source: AggregateReviewerOutcomes | undefined,
): void {
  if (!source) return;
  for (const key of REVIEWER_OUTCOME_KEYS) {
    const value = source[key];
    if (value !== undefined) {
      target[key] = (target[key] ?? 0) + value;
    }
  }
}

function isErrorEvent(event: TraceEvent): boolean {
  return event.errorCode !== undefined || event.decisionCode === "timeout";
}

function addEventToStage(stage: StageAggregate, event: TraceEvent): void {
  stage.events += 1;
  stage.latencyMs += event.latencyMs ?? 0;
  stage.costUsd += event.costUsd ?? 0;
  if (isErrorEvent(event)) stage.errorEvents += 1;
  if (event.decisionCode === "timeout") stage.timeoutEvents += 1;
  if (event.decisionCode !== undefined) bump(stage.decisionCodes, event.decisionCode);
  if (event.counts) {
    for (const [key, value] of Object.entries(event.counts)) bump(stage.counts, key, value);
  }
  addOutcomes(stage.reviewerOutcomes, event.reviewerOutcomes);
}

/** Local-only aggregation; dedupes operationId+stage defensively. */
export function aggregateTraceEvents(events: readonly TraceEvent[]): TraceAggregate {
  const seen = new Set<string>();
  const operationIds = new Set<string>();
  const versions = new Map<string, { aggregate: VersionAggregate; operations: Set<string> }>();
  const totals = emptyStage();
  let duplicatesRemoved = 0;
  let totalLatencyMs = 0;
  let totalCostUsd = 0;

  for (const raw of events) {
    const event = sanitizeTraceEvent(raw);
    if (!event) continue;
    const key = `${event.operationId}\u0000${event.stage}`;
    if (seen.has(key)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(key);
    operationIds.add(event.operationId);

    totalLatencyMs += event.latencyMs ?? 0;
    totalCostUsd += event.costUsd ?? 0;
    addEventToStage(totals, event);

    const versionKey = `${event.modelVersion ?? "unknown"}/${event.promptVersion ?? "unknown"}`;
    let version = versions.get(versionKey);
    if (!version) {
      version = {
        operations: new Set<string>(),
        aggregate: {
          modelVersion: event.modelVersion ?? null,
          promptVersion: event.promptVersion ?? null,
          operations: 0,
          events: 0,
          latencyMs: 0,
          costUsd: 0,
          errorEvents: 0,
          timeoutEvents: 0,
          decisionCodes: {},
          counts: {},
          reviewerOutcomes: {},
          stages: {},
        },
      };
      versions.set(versionKey, version);
    }
    version.operations.add(event.operationId);
    const aggregate = version.aggregate;
    aggregate.events += 1;
    aggregate.latencyMs += event.latencyMs ?? 0;
    aggregate.costUsd += event.costUsd ?? 0;
    if (isErrorEvent(event)) aggregate.errorEvents += 1;
    if (event.decisionCode === "timeout") aggregate.timeoutEvents += 1;
    if (event.decisionCode !== undefined) bump(aggregate.decisionCodes, event.decisionCode);
    if (event.counts) {
      for (const [countKey, value] of Object.entries(event.counts)) {
        bump(aggregate.counts, countKey, value);
      }
    }
    addOutcomes(aggregate.reviewerOutcomes, event.reviewerOutcomes);
    const stage = (aggregate.stages[event.stage] ??= emptyStage());
    addEventToStage(stage, event);
  }

  for (const version of versions.values()) {
    version.aggregate.operations = version.operations.size;
  }

  return {
    events: seen.size,
    operations: operationIds.size,
    duplicatesRemoved,
    totalLatencyMs,
    totalCostUsd,
    decisionCodes: totals.decisionCodes,
    counts: totals.counts,
    reviewerOutcomes: totals.reviewerOutcomes,
    versions: Object.fromEntries(
      [...versions.entries()].map(([key, value]) => [key, value.aggregate]),
    ),
  };
}

export type VersionComparison = {
  costUsd: number;
  latencyMs: number;
  errorEvents: number;
  timeoutEvents: number;
  reviewerOutcomes: Record<ReviewerOutcomeKey, number>;
};

/** Compare two experiment versions from local aggregates only. */
export function compareVersionAggregates(
  baseline: VersionAggregate,
  candidate: VersionAggregate,
): VersionComparison {
  const reviewerOutcomes = {} as Record<ReviewerOutcomeKey, number>;
  for (const key of REVIEWER_OUTCOME_KEYS) {
    reviewerOutcomes[key] =
      (candidate.reviewerOutcomes[key] ?? 0) - (baseline.reviewerOutcomes[key] ?? 0);
  }
  return {
    costUsd: candidate.costUsd - baseline.costUsd,
    latencyMs: candidate.latencyMs - baseline.latencyMs,
    errorEvents: candidate.errorEvents - baseline.errorEvents,
    timeoutEvents: candidate.timeoutEvents - baseline.timeoutEvents,
    reviewerOutcomes,
  };
}

/**
 * Langfuse-compatible mapping (offline fixture/function only).
 * Automatic input/output capture is explicitly disabled and no input/output
 * keys are ever emitted. There is no exporter here: callers would need a
 * separately approved service/configuration before sending this payload.
 */
export const LANGFUSE_CAPTURE_POLICY = Object.freeze({
  automaticInputOutputCapture: false,
  input: false,
  output: false,
});

export type LangfuseTraceBody = {
  id: string;
  timestamp: string;
  name: string;
  metadata: Record<string, unknown>;
};

export type LangfuseSpanBody = {
  id: string;
  traceId: string;
  name: string;
  startTime: string;
  endTime: string;
  level: "DEFAULT" | "ERROR";
  metadata: Record<string, unknown>;
};

export type LangfuseIngestionEvent =
  | {
      id: string;
      timestamp: string;
      type: "trace-create";
      body: LangfuseTraceBody;
    }
  | {
      id: string;
      timestamp: string;
      type: "span-create";
      body: LangfuseSpanBody;
    };

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function hex32(seed: string): string {
  const parts = [
    fnv1a(seed),
    fnv1a(`1:${seed}`),
    fnv1a(`2:${seed}`),
    fnv1a(`3:${seed}`),
  ];
  return parts.map((part) => part.toString(16).padStart(8, "0")).join("");
}

function isoOrFallback(value: string | undefined): string {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return "1970-01-01T00:00:00.000Z";
}

function langfuseMetadata(event: TraceEvent): Record<string, unknown> {
  const metadata: Record<string, unknown> = {
    operationId: event.operationId,
    stage: event.stage,
    surface: event.surface,
  };
  if (event.modelVersion !== undefined) metadata.modelVersion = event.modelVersion;
  if (event.promptVersion !== undefined) metadata.promptVersion = event.promptVersion;
  if (event.decisionCode !== undefined) metadata.decisionCode = event.decisionCode;
  if (event.errorCode !== undefined) metadata.errorCode = event.errorCode;
  if (event.retryCount !== undefined) metadata.retryCount = event.retryCount;
  if (event.counts !== undefined) metadata.counts = { ...event.counts };
  if (event.latencyMs !== undefined) metadata.latencyMs = event.latencyMs;
  if (event.costUsd !== undefined) metadata.costUsd = event.costUsd;
  if (event.reviewerOutcomes !== undefined) {
    metadata.reviewerOutcomes = { ...event.reviewerOutcomes };
  }
  return metadata;
}

export type LangfuseBatch = { batch: LangfuseIngestionEvent[] };

/**
 * Pure mapping to Langfuse ingestion batch shape. Sanitizes every input and
 * dedupes operationId+stage so duplicate replays cannot duplicate costs.
 */
export function toLangfuseBatch(
  events: readonly unknown[],
  options: { timestamp?: string } = {},
): LangfuseBatch {
  const timestamp = isoOrFallback(options.timestamp);
  const baseTime = Date.parse(timestamp);
  const seen = new Set<string>();
  const byOperation = new Map<string, TraceEvent[]>();

  for (const raw of events) {
    const event = sanitizeTraceEvent(raw);
    if (!event) continue;
    const key = `${event.operationId}\u0000${event.stage}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const list = byOperation.get(event.operationId);
    if (list) list.push(event);
    else byOperation.set(event.operationId, [event]);
  }

  const batch: LangfuseIngestionEvent[] = [];
  for (const [operationId, operationEvents] of byOperation) {
    const first = operationEvents[0]!;
    const traceId = hex32(`trace:${operationId}`);
    const traceMetadata: Record<string, unknown> = {
      operationId,
      surface: first.surface,
      stages: operationEvents.map((event) => event.stage),
      spanCount: operationEvents.length,
    };
    if (first.modelVersion !== undefined) {
      traceMetadata.modelVersion = first.modelVersion;
    }
    if (first.promptVersion !== undefined) traceMetadata.promptVersion = first.promptVersion;

    batch.push({
      id: hex32(`event:trace:${operationId}`),
      timestamp,
      type: "trace-create",
      body: {
        id: traceId,
        timestamp,
        name: `eval ${first.surface}`,
        metadata: traceMetadata,
      },
    });

    for (const event of operationEvents) {
      const startMs = Number.isFinite(baseTime) ? baseTime : 0;
      const endTime = new Date(startMs + (event.latencyMs ?? 0)).toISOString();
      batch.push({
        id: hex32(`event:span:${operationId}:${event.stage}`),
        timestamp,
        type: "span-create",
        body: {
          id: hex32(`span:${operationId}:${event.stage}`),
          traceId,
          name: event.stage,
          startTime: timestamp,
          endTime,
          level: isErrorEvent(event) || event.decisionCode === "timeout" ? "ERROR" : "DEFAULT",
          metadata: langfuseMetadata(event),
        },
      });
    }
  }

  return { batch };
}
