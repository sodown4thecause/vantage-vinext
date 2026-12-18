import {
  createSummaryMessage,
  mapToolResults,
  splitMessages,
  type MapToolResultContext,
  type ModelMessage,
} from "ai";

export const MAX_TOOL_RESULT_CHARS = 4000;
export const MAX_RECENT_TOKENS = 6000;
export const KEEP_RECENT_EXCHANGES = 8;

type ToolResultOutput = MapToolResultContext["output"];

export type TrimToolResultsOptions = {
  maxChars?: number;
};

export type CompactModelMessagesOptions = {
  maxToolResultChars?: number;
  maxRecentTokens?: number;
  keepRecentExchanges?: number;
  keepCurrentTurn?: boolean;
  countTokens?: (messages: readonly ModelMessage[]) => number;
};

function truncateTextValue(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  let keep = Math.max(0, maxChars);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const removed = value.length - keep;
    const marker = `\n...[truncated ${removed} chars]`;
    const nextKeep = maxChars - marker.length;
    if (nextKeep <= 0) return value.slice(0, Math.max(0, maxChars));
    if (nextKeep === keep) return `${value.slice(0, keep)}${marker}`;
    keep = nextKeep;
  }
  const removed = value.length - keep;
  const marker = `\n...[truncated ${removed} chars]`;
  if (marker.length >= maxChars) return value.slice(0, Math.max(0, maxChars));
  return `${value.slice(0, Math.max(0, maxChars - marker.length))}${marker}`;
}

function jsonChars(value: unknown): number {
  return JSON.stringify(value)?.length ?? 0;
}

function trimJsonValue(
  value: unknown,
  maxChars: number,
): { truncated: true; originalChars: number; preview?: string } | undefined {
  const serialized = JSON.stringify(value) ?? "null";
  if (serialized.length <= maxChars) return undefined;

  const base = { truncated: true as const, originalChars: serialized.length };
  if (jsonChars({ ...base, preview: "" }) > maxChars) return base;

  let low = 0;
  let high = Math.min(serialized.length, maxChars);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = { ...base, preview: serialized.slice(0, mid) };
    if (jsonChars(candidate) <= maxChars) low = mid;
    else high = mid - 1;
  }
  return { ...base, preview: serialized.slice(0, low) };
}

function trimContentParts(
  content: Extract<ToolResultOutput, { type: "content" }>["value"],
  maxChars: number,
): Extract<ToolResultOutput, { type: "content" }>["value"] | undefined {
  let remaining = maxChars;
  let changed = false;
  const next: Extract<ToolResultOutput, { type: "content" }>["value"] = [];

  for (const item of content) {
    if (item.type === "text") {
      if (item.text.length <= remaining) {
        next.push(item);
        remaining -= item.text.length;
        continue;
      }
      changed = true;
      if (remaining > 0) {
        next.push({ ...item, text: truncateTextValue(item.text, remaining) });
        remaining = 0;
      }
      continue;
    }
    changed = true;
    const mediaType =
      "mediaType" in item && typeof item.mediaType === "string"
        ? item.mediaType
        : undefined;
    const marker = mediaType
      ? `[${item.type} omitted: ${mediaType}]`
      : `[${item.type} omitted]`;
    if (remaining <= 0) continue;
    const piece = truncateTextValue(marker, remaining);
    next.push({ type: "text", text: piece });
    remaining -= piece.length;
  }

  return changed ? next : undefined;
}

/**
 * Bounds one tool-result payload without changing its `text`/`json` shape.
 * Oversized JSON values become a valid JSON object with a bounded preview.
 */
export function trimToolResultOutput(
  output: ToolResultOutput,
  maxChars: number = MAX_TOOL_RESULT_CHARS,
): ToolResultOutput | undefined {
  const cap = Math.max(64, Math.floor(maxChars));
  switch (output.type) {
    case "text":
    case "error-text": {
      const value = truncateTextValue(output.value, cap);
      return value === output.value ? undefined : { ...output, value };
    }
    case "json":
    case "error-json": {
      const value = trimJsonValue(output.value, cap);
      return value === undefined ? undefined : { ...output, value };
    }
    case "content": {
      const value = trimContentParts(output.value, cap);
      if (value === undefined) return undefined;
      if (value.length === 0) {
        return { ...output, value: [{ type: "text", text: "[content omitted]" }] };
      }
      return { ...output, value };
    }
    case "execution-denied":
      return undefined;
  }
}

/** Trims oversized tool-result payloads in place, preserving tool call identity. */
export function trimLargeToolResults(
  messages: readonly ModelMessage[],
  options: TrimToolResultsOptions = {},
): ModelMessage[] {
  const maxChars = options.maxChars ?? MAX_TOOL_RESULT_CHARS;
  return mapToolResults(messages, ({ output }) => {
    const next = trimToolResultOutput(output, maxChars);
    return next === output ? undefined : next;
  });
}

/** Deterministic cheap token estimate used when no counter is supplied. */
export function estimateTokens(messages: readonly ModelMessage[]): number {
  let chars = 0;
  for (const message of messages) {
    chars += JSON.stringify(message)?.length ?? 0;
  }
  return Math.ceil(chars / 4);
}

/**
 * Trims large tool results, then keeps recent exchanges/current turn within a
 * token budget. Dropped older messages are replaced with a deterministic
 * summary marker; no model call is made or hidden.
 */
export function compactModelMessages(
  messages: readonly ModelMessage[],
  options: CompactModelMessagesOptions = {},
): ModelMessage[] {
  const trimmed = trimLargeToolResults(messages, {
    maxChars: options.maxToolResultChars,
  });
  const maxRecentTokens = Math.max(
    0,
    Math.floor(options.maxRecentTokens ?? MAX_RECENT_TOKENS),
  );
  const keepRecentExchanges = Math.max(
    0,
    Math.floor(options.keepRecentExchanges ?? KEEP_RECENT_EXCHANGES),
  );
  const keepCurrentTurn = options.keepCurrentTurn ?? true;
  const countTokens = options.countTokens ?? estimateTokens;

  const split = splitMessages({
    messages: trimmed,
    keepCurrentTurn,
    maxRecentTokens,
    keepRecentExchanges,
    countTokens,
  });

  if (split.older.length === 0) {
    return [...split.system, ...split.custom, ...split.recent];
  }

  const summary = createSummaryMessage(
    `[Earlier conversation compacted: ${split.older.length} older message(s) omitted to fit the context window. Ask if you need details from earlier turns.]`,
  );
  return [...split.system, ...split.custom, summary, ...split.recent];
}
