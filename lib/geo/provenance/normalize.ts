import type {
  GeoAccessMode,
  GeoCitationRecord,
  GeoObservationInput,
  GeoObservationStatus,
  NormalizeResult,
} from "./types";

/** Inline storage cap for raw answers; overflow belongs in `rawAnswerBlobRef`. */
export const MAX_RAW_ANSWER_CHARS = 131_072;

const ACCESS_MODES: ReadonlySet<string> = new Set(["api", "scraped_ui", "unknown"]);
const STATUSES: ReadonlySet<string> = new Set(["ok", "error", "partial", "skipped"]);

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function metadataOrNull(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function domainFromUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** Stable key for idempotent run writes: trim, lowercase, collapse whitespace. */
export function promptKey(prompt: string): string {
  return prompt.trim().toLowerCase().replace(/\s+/g, " ");
}

export function capRawAnswer(
  text: string,
  max: number = MAX_RAW_ANSWER_CHARS,
): { text: string; truncated: boolean; blobRef: null } {
  if (max < 0) max = 0;
  const truncated = text.length > max;
  return { text: truncated ? text.slice(0, max) : text, truncated, blobRef: null };
}

function normalizeCitation(value: unknown): GeoCitationRecord {
  const source = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const url = stringOrNull(source.url);
  return {
    // Deriving a domain from a URL is normalization, not invention.
    url,
    domain: stringOrNull(source.domain) ?? domainFromUrl(url),
    title: stringOrNull(source.title),
    snippet: stringOrNull(source.snippet),
    position: numberOrNull(source.position),
    sourceKind: stringOrNull(source.sourceKind),
  };
}

/**
 * Map a collector/conversation-like result into a persistable observation and
 * citations. Never throws on sparse input and never fabricates missing values.
 */
export function normalizeObservation(input: GeoObservationInput): NormalizeResult {
  const error = stringOrNull(input.error);
  const rawAnswer = stringOrNull(input.rawAnswer);
  const capped = rawAnswer !== null ? capRawAnswer(rawAnswer) : { text: null, truncated: false };

  const requestedStatus = stringOrNull(input.status);
  const status: GeoObservationStatus = STATUSES.has(requestedStatus ?? "")
    ? (requestedStatus as GeoObservationStatus)
    : error !== null
      ? "error"
      : "ok";

  const requestedAccess = stringOrNull(input.accessMode);
  const accessMode: GeoAccessMode = ACCESS_MODES.has(requestedAccess ?? "")
    ? (requestedAccess as GeoAccessMode)
    : "unknown";

  const citations = Array.isArray(input.citations)
    ? input.citations.map(normalizeCitation)
    : [];

  return {
    observation: {
      engine: stringOrNull(input.engine) ?? "unknown",
      accessMode,
      status,
      model: stringOrNull(input.model),
      provider: stringOrNull(input.provider),
      latencyMs: numberOrNull(input.latencyMs),
      costUsd: numberOrNull(input.costUsd)?.toString() ?? null,
      error,
      rawAnswer: capped.text,
      // Keep an explicit overflow ref when supplied; otherwise null for the MVP.
      rawAnswerBlobRef: stringOrNull(input.rawAnswerBlobRef),
      metadata: metadataOrNull(input.metadata),
    },
    citations,
  };
}
