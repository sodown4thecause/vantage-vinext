import type { TokenUsageTotals } from "ai";

export const CHAT_SERVICE_TAG = "workspace-chat";
export const CHAT_STREAM_RETRIES = 2;
export const CHAT_STREAM_FIRST_CHUNK_TIMEOUT_MS = 15_000;

export type ChatStepErrorEventLike = {
  provider?: unknown;
  modelId?: unknown;
  stepNumber?: unknown;
  error?: unknown;
};

export type ChatStepErrorMetadata = {
  service: string;
  provider: string;
  modelId: string;
  stepNumber: number;
  errorName: string;
  statusCode?: number;
};

export type ChatTokenUsageMetadata = {
  service: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

function safeLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, 120);
}

function safeNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function safeStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  let raw: unknown;
  try {
    const record = error as { statusCode?: unknown; status?: unknown };
    raw = record.statusCode ?? record.status;
  } catch {
    return undefined;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.trunc(raw);
  if (typeof raw === "string" && /^\d{3}$/.test(raw)) return Number(raw);
  return undefined;
}

/**
 * Extracts only safe, bounded metadata from a failed model step. Never include
 * error messages, provider bodies, tool results, tokens or credentials.
 */
export function chatStepErrorMetadata(
  event: ChatStepErrorEventLike = {},
): ChatStepErrorMetadata {
  let errorName = "UnknownError";
  try {
    if (event.error && typeof event.error === "object") {
      errorName = safeLabel(
        (event.error as { name?: unknown }).name,
        "UnknownError",
      );
    }
  } catch {
    errorName = "UnknownError";
  }
  const metadata: ChatStepErrorMetadata = {
    service: CHAT_SERVICE_TAG,
    provider: safeLabel(event.provider, "unknown"),
    modelId: safeLabel(event.modelId, "unknown"),
    stepNumber: safeNumber(event.stepNumber, -1),
    errorName,
  };
  const statusCode = safeStatusCode(event.error);
  if (statusCode !== undefined) metadata.statusCode = statusCode;
  return metadata;
}

export function logChatStepError(event: ChatStepErrorEventLike = {}): void {
  console.error("[chat] model stream step failed", chatStepErrorMetadata(event));
}

/** Logs a failed chat request: the error's name and database code only, never its text. */
export function logChatRequestError(error: unknown): void {
  const { errorName } = chatStepErrorMetadata({ error });
  let code: unknown;
  try {
    code = (error as { cause?: { code?: unknown } } | null)?.cause?.code ?? (error as { code?: unknown } | null)?.code;
  } catch {
    // An error that cannot be read must not replace the 500 response.
  }
  console.error("[chat] request failed", { service: CHAT_SERVICE_TAG, errorName, code: safeLabel(code, "none") });
}

export function chatTokenUsageMetadata(
  totals: Partial<TokenUsageTotals> | undefined,
): ChatTokenUsageMetadata {
  return {
    service: CHAT_SERVICE_TAG,
    inputTokens: safeNumber(totals?.inputTokens, 0),
    outputTokens: safeNumber(totals?.outputTokens, 0),
    totalTokens: safeNumber(totals?.totalTokens, 0),
  };
}

export function logChatTokenUsage(
  totals: Partial<TokenUsageTotals> | undefined,
): void {
  console.info("[chat] model token usage", chatTokenUsageMetadata(totals));
}

export function buildChatStreamReliabilityOptions(
  onStepError: (event: ChatStepErrorEventLike) => void = logChatStepError,
) {
  return {
    streamRetries: CHAT_STREAM_RETRIES,
    timeout: { firstChunkMs: CHAT_STREAM_FIRST_CHUNK_TIMEOUT_MS },
    onStepError,
  };
}
