import { ALTERNATE_DECISION_MODEL, DEFAULT_DECISION_MODEL } from "@/lib/ai/decision";

/**
 * Learning loop #196: calibrated per-question gate thresholds.
 *
 * Pure calibration helpers plus a workspace-scoped store. A threshold is
 * chosen per model × platform × question to keep surfaced-then-skipped under
 * the precision target; below the minimum sample size the fixed 0.5 default
 * stays in force.
 */

export const GATE_QUESTION_IDS = [
  "alreadyAnswered",
  "liveOpening",
  "founderCanAdd",
  "concreteEvidence",
] as const;
export type GateQuestionId = (typeof GATE_QUESTION_IDS)[number];

export const DEFAULT_GATE_THRESHOLD = 0.5;
export const DEFAULT_GATE_TARGET_PRECISION = 0.9;
export const DEFAULT_GATE_MIN_N = 50;

export type GateThresholdMap = Partial<Record<GateQuestionId, number>>;
export type ResolvedGateThresholds = Record<GateQuestionId, number>;

export function isGateQuestionId(value: unknown): value is GateQuestionId {
  return (
    typeof value === "string" &&
    (GATE_QUESTION_IDS as readonly string[]).includes(value)
  );
}

export function validThreshold(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function resolveGateThresholds(map: GateThresholdMap = {}): ResolvedGateThresholds {
  const out = {} as ResolvedGateThresholds;
  for (const question of GATE_QUESTION_IDS) {
    const value = map[question];
    out[question] = validThreshold(value) ? value : DEFAULT_GATE_THRESHOLD;
  }
  return out;
}

/**
 * "Passes the gate" probability for one question. alreadyAnswered is
 * inverted: a low probability of already-answered means the thread passes.
 */
export function passProbability(question: GateQuestionId, probability: number): number {
  const clamped = Math.min(1, Math.max(0, probability));
  return question === "alreadyAnswered" ? 1 - clamped : clamped;
}

export type GateCalibrationSample = {
  passProbability: number;
  positive: boolean;
};

export function brierScore(samples: readonly GateCalibrationSample[]): number | null {
  if (!samples.length) return null;
  let total = 0;
  for (const sample of samples) {
    const actual = sample.positive ? 1 : 0;
    total += (sample.passProbability - actual) ** 2;
  }
  return total / samples.length;
}

export type CalibratedThresholdResult = {
  threshold: number;
  sampleSize: number;
  brier: number | null;
  stored: boolean;
};

/**
 * Pick the most permissive cutoff whose precision stays at or above target.
 * With fewer than minN samples (or no cutoff that meets target) keep 0.5 and
 * do not store a row.
 */
export function calibrateThreshold(
  samples: readonly GateCalibrationSample[],
  options: { targetPrecision?: number; minN?: number; fallback?: number } = {},
): CalibratedThresholdResult {
  const targetPrecision = options.targetPrecision ?? DEFAULT_GATE_TARGET_PRECISION;
  const minN = options.minN ?? DEFAULT_GATE_MIN_N;
  const fallback = options.fallback ?? DEFAULT_GATE_THRESHOLD;
  const brier = brierScore(samples);
  if (samples.length < minN) {
    return { threshold: fallback, sampleSize: samples.length, brier, stored: false };
  }
  // Linear after one sort: candidates ascend, so the first threshold meeting
  // precision has the largest predicted set (most recall).
  const sorted = [...samples].sort(
    (a, b) => a.passProbability - b.passProbability,
  );
  const totalPositive = sorted.filter((sample) => sample.positive).length;
  let positiveBefore = 0;
  let i = 0;
  while (i < sorted.length) {
    const threshold = sorted[i]!.passProbability;
    let j = i;
    let groupPositive = 0;
    while (j < sorted.length && sorted[j]!.passProbability === threshold) {
      if (sorted[j]!.positive) groupPositive += 1;
      j += 1;
    }
    const predicted = sorted.length - i;
    const truePositive = totalPositive - positiveBefore;
    const precision = truePositive / predicted;
    if (precision + 1e-12 >= targetPrecision) {
      return { threshold, sampleSize: samples.length, brier, stored: true };
    }
    positiveBefore += groupPositive;
    i = j;
  }
  return { threshold: fallback, sampleSize: samples.length, brier, stored: false };
}

export type GateCalibrationRow = {
  threadKey: string;
  platform: string;
  modelId: string;
  probabilities: Record<string, unknown>;
  verdict: string | null;
  positive: boolean | null;
  skipReason: string | null;
  calledAt: string;
};

export type CalibratedThreshold = {
  modelId: string;
  platform: string;
  question: GateQuestionId;
  threshold: number;
  sampleSize: number;
  brier: number | null;
  stored: boolean;
};

export type ModelBrierSummary = {
  n: number;
  overall: number | null;
  byQuestion: Partial<Record<GateQuestionId, number | null>>;
};

export type CalibrationReport = {
  n: number;
  labelled: { total: number; positive: number; negative: number };
  minN: number;
  targetPrecision: number;
  thresholds: CalibratedThreshold[];
  brierByModel: Record<string, ModelBrierSummary>;
  agreement: { paired: number; agreed: number; rate: number | null };
};

function numericProbability(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 1) return null;
  return value;
}

function latestPerModelThread(rows: readonly GateCalibrationRow[]): GateCalibrationRow[] {
  const sorted = [...rows].sort((a, b) => b.calledAt.localeCompare(a.calledAt));
  const seen = new Set<string>();
  const latest: GateCalibrationRow[] = [];
  for (const row of sorted) {
    const key = `${row.modelId}\u0000${row.threadKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    latest.push(row);
  }
  return latest;
}

export function calibrateDecisionLabels(
  rows: readonly GateCalibrationRow[],
  options: {
    primaryModelId?: string;
    alternateModelId?: string;
    targetPrecision?: number;
    minN?: number;
  } = {},
): CalibrationReport {
  const targetPrecision = options.targetPrecision ?? DEFAULT_GATE_TARGET_PRECISION;
  const minN = options.minN ?? DEFAULT_GATE_MIN_N;
  const primary = options.primaryModelId ?? DEFAULT_DECISION_MODEL;
  const alternate = options.alternateModelId ?? ALTERNATE_DECISION_MODEL;
  const latest = latestPerModelThread(rows);
  const labelledRows = latest.filter((row) => row.positive !== null);
  const positive = labelledRows.filter((row) => row.positive === true).length;
  const negative = labelledRows.filter((row) => row.positive === false).length;

  const groups = new Map<string, { modelId: string; platform: string; rows: GateCalibrationRow[] }>();
  for (const row of labelledRows) {
    const key = `${row.modelId}\u0000${row.platform}`;
    const group = groups.get(key) ?? { modelId: row.modelId, platform: row.platform, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  const thresholds: CalibratedThreshold[] = [];
  for (const group of groups.values()) {
    for (const question of GATE_QUESTION_IDS) {
      const samples: GateCalibrationSample[] = [];
      for (const row of group.rows) {
        const raw = numericProbability(row.probabilities[question]);
        if (raw === null) continue;
        samples.push({
          passProbability: passProbability(question, raw),
          positive: row.positive === true,
        });
      }
      const result = calibrateThreshold(samples, { targetPrecision, minN });
      // alreadyAnswered was calibrated on the pass scale (1 - p); convert the
      // cutoff back to the raw probability the runtime judge compares against.
      const threshold =
        question === "alreadyAnswered" && result.stored
          ? Math.min(1, 1 - result.threshold + 1e-6)
          : result.threshold;
      thresholds.push({
        modelId: group.modelId,
        platform: group.platform,
        question,
        ...result,
        threshold,
      });
    }
  }
  thresholds.sort(
    (a, b) =>
      a.modelId.localeCompare(b.modelId) ||
      a.platform.localeCompare(b.platform) ||
      GATE_QUESTION_IDS.indexOf(a.question) - GATE_QUESTION_IDS.indexOf(b.question),
  );

  const brierByModel: Record<string, ModelBrierSummary> = {};
  const models = new Set(labelledRows.map((row) => row.modelId));
  for (const modelId of models) {
    const modelRows = labelledRows.filter((row) => row.modelId === modelId);
    const allSamples: GateCalibrationSample[] = [];
    const byQuestion: Partial<Record<GateQuestionId, number | null>> = {};
    for (const question of GATE_QUESTION_IDS) {
      const samples: GateCalibrationSample[] = [];
      for (const row of modelRows) {
        const raw = numericProbability(row.probabilities[question]);
        if (raw === null) continue;
        const sample = {
          passProbability: passProbability(question, raw),
          positive: row.positive === true,
        };
        samples.push(sample);
        allSamples.push(sample);
      }
      byQuestion[question] = brierScore(samples);
    }
    brierByModel[modelId] = {
      n: modelRows.length,
      overall: brierScore(allSamples),
      byQuestion,
    };
  }

  const byThread = new Map<string, { primary?: GateCalibrationRow; alternate?: GateCalibrationRow }>();
  for (const row of latest) {
    const entry = byThread.get(row.threadKey) ?? {};
    if (row.modelId === primary) entry.primary = row;
    if (row.modelId === alternate) entry.alternate = row;
    byThread.set(row.threadKey, entry);
  }
  let paired = 0;
  let agreed = 0;
  for (const entry of byThread.values()) {
    if (!entry.primary || !entry.alternate) continue;
    if (entry.primary.verdict === null || entry.alternate.verdict === null) continue;
    paired += 1;
    if (entry.primary.verdict === entry.alternate.verdict) agreed += 1;
  }

  return {
    n: labelledRows.length,
    labelled: { total: labelledRows.length, positive, negative },
    minN,
    targetPrecision,
    thresholds,
    brierByModel,
    agreement: { paired, agreed, rate: paired > 0 ? agreed / paired : null },
  };
}

/** Reads active rows for one workspace/model/platform; falls back to empty. */
export async function loadActiveGateThresholds(
  workspaceId: string | null | undefined,
  modelId: string,
  platform: string,
): Promise<GateThresholdMap> {
  if (!workspaceId) return {};
  try {
    const { hasDatabaseUrl, getDb } = await import("@/lib/db/client");
    if (!hasDatabaseUrl()) return {};
    const { gateThresholds } = await import("@/lib/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const rows = await getDb()
      .select({ question: gateThresholds.question, threshold: gateThresholds.threshold })
      .from(gateThresholds)
      .where(
        and(
          eq(gateThresholds.workspaceId, workspaceId),
          eq(gateThresholds.modelId, modelId),
          eq(gateThresholds.platform, platform),
          eq(gateThresholds.active, true),
        ),
      );
    const out: GateThresholdMap = {};
    for (const row of rows) {
      if (isGateQuestionId(row.question) && validThreshold(row.threshold)) {
        out[row.question] = row.threshold;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function parseTargetPrecision(raw: string | undefined): number {
  const value = Number(raw);
  return raw?.trim() && Number.isFinite(value) && value > 0 && value <= 1
    ? value
    : DEFAULT_GATE_TARGET_PRECISION;
}

export function parseMinN(raw: string | undefined): number {
  const value = Number(raw);
  return raw?.trim() && Number.isInteger(value) && value > 0
    ? value
    : DEFAULT_GATE_MIN_N;
}
