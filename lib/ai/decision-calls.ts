import type { DecisionAnswer } from "./decision";

/**
 * Learning loop #195: every decision-model call is logged through one
 * injectable sink. Raw thread text never enters this record — only the hash
 * of the model state, per-question probabilities, confidence, threshold,
 * verdict and usage.
 */

export const DECISION_CALL_STAGES = [
  "gate",
  "outcome",
  "pairwise",
  "scoring",
  "routing",
  "other",
] as const;
export type DecisionCallStage = (typeof DECISION_CALL_STAGES)[number];

export type DecisionCallProbabilities = Record<
  string,
  number | Record<string, number>
>;

export type DecisionCallRecord = {
  workspaceId?: string | null;
  threadKey?: string | null;
  runId?: string | null;
  stage: DecisionCallStage;
  modelId: string;
  stateSha256: string;
  probabilities: DecisionCallProbabilities;
  confidence?: Record<string, number> | null;
  threshold?: number | null;
  thresholds?: Record<string, number> | null;
  verdict?: string | null;
  latencyMs: number;
  inputTokens?: number | null;
};

export type DecisionCallSink = (
  record: DecisionCallRecord,
) => Promise<void> | void;

/** Stable JSON: object keys sorted recursively so the hash is order-free. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value
      .map((item) => (item === undefined ? "null" : stableStringify(item)))
      .join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
    .join(",")}}`;
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Hash of the decision state only; raw state is never stored or logged. */
export function hashDecisionState(state: unknown): Promise<string> {
  return sha256Hex(stableStringify(state));
}

/** Per-question probabilities: booleans as numbers, choice/score as maps. */
export function probabilitiesFromAnswers(
  answers: Record<string, DecisionAnswer>,
): DecisionCallProbabilities {
  const out: DecisionCallProbabilities = {};
  for (const [id, answer] of Object.entries(answers)) {
    if (answer.type === "boolean") {
      out[id] = answer.probability;
    } else if (
      (answer.type === "score" || answer.type === "choice") &&
      answer.probabilities
    ) {
      out[id] = answer.probabilities;
    } else if (answer.type === "score") {
      out[id] = answer.score;
    }
  }
  return out;
}

export type DecisionVerdictResolver =
  | string
  | null
  | ((answers: Record<string, DecisionAnswer>) => string | null | undefined);

export type DecisionCallContext = {
  workspaceId?: string | null;
  threadKey?: string | null;
  runId?: string | null;
  stage?: DecisionCallStage;
  threshold?: number | null;
  thresholds?: Record<string, number> | null;
  verdict?: DecisionVerdictResolver;
  sink?: DecisionCallSink;
  /** Caller logs the record itself (e.g. with extra fields); skip auto-emit. */
  suppressLog?: boolean;
};

export function resolveVerdict(
  resolver: DecisionVerdictResolver | undefined,
  answers: Record<string, DecisionAnswer>,
): string | null {
  if (typeof resolver === "function") {
    try {
      const verdict = resolver(answers);
      return typeof verdict === "string" ? verdict : null;
    } catch {
      return null;
    }
  }
  return typeof resolver === "string" ? resolver : null;
}

async function defaultDecisionCallSink(record: DecisionCallRecord): Promise<void> {
  const { hasDatabaseUrl, getDb } = await import("@/lib/db/client");
  if (!hasDatabaseUrl()) return;
  const { decisionCalls } = await import("@/lib/db/schema");
  await getDb()
    .insert(decisionCalls)
    .values({
      workspaceId: record.workspaceId ?? null,
      threadKey: record.threadKey ?? null,
      runId: record.runId ?? null,
      stage: record.stage,
      modelId: record.modelId,
      stateSha256: record.stateSha256,
      probabilities: record.probabilities,
      confidence: record.confidence ?? null,
      threshold: record.threshold ?? null,
      thresholds: record.thresholds ?? null,
      verdict: record.verdict ?? null,
      latencyMs: Math.max(0, Math.round(record.latencyMs)),
      inputTokens: record.inputTokens ?? null,
    });
}

let activeSink: DecisionCallSink = defaultDecisionCallSink;

/** Injectable sink for tests and alternate backends. */
export function setDecisionCallSink(sink?: DecisionCallSink): void {
  activeSink = sink ?? defaultDecisionCallSink;
}

export function resetDecisionCallSink(): void {
  activeSink = defaultDecisionCallSink;
}

/**
 * Best-effort log write: a logging failure never breaks the decision call.
 * Returns true when the sink completed without throwing.
 */
export async function emitDecisionCall(
  record: DecisionCallRecord,
  sink?: DecisionCallSink,
): Promise<boolean> {
  try {
    await (sink ?? activeSink)(record);
    return true;
  } catch (error) {
    console.error(
      "[decision-calls] sink failed",
      error instanceof Error ? error.name : "UnknownError",
    );
    return false;
  }
}

/** use/edit = positive, skip = negative, anything else unlabeled. */
export function labelForDecisionAction(
  action: string | null | undefined,
): "positive" | "negative" | null {
  if (action === "use" || action === "edit") return "positive";
  if (action === "skip") return "negative";
  return null;
}
