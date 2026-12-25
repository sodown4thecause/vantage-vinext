import { OUTCOME_LABELS, OUTCOME_REGEX_MODEL_ID, type OutcomeLabel } from "./outcome-labeller";

/**
 * Agreement report for the outcome labeller vs the regex watcher. Pairs the
 * latest regex and model calls for the same reply (thread key + state hash)
 * and reports counts/rates per label. No reply text is present.
 */

export type OutcomeCallRow = {
  threadKey: string;
  stateSha256: string;
  modelId: string;
  probabilities: Record<string, unknown>;
  calledAt: string;
};

export type OutcomeAgreementLabel = {
  n: number;
  agreed: number;
  rate: number | null;
  regexTrue: number;
  modelTrue: number;
  modelOnly: number;
  regexOnly: number;
};

export type OutcomeAgreementReport = {
  paired: number;
  models: Record<
    string,
    {
      labels: Record<OutcomeLabel, OutcomeAgreementLabel>;
      overall: { comparisons: number; agreed: number; rate: number | null };
    }
  >;
};

function booleanProbability(value: unknown, threshold: number): boolean | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value >= threshold;
}

function latestRows(rows: readonly OutcomeCallRow[]): OutcomeCallRow[] {
  const sorted = [...rows].sort((a, b) => b.calledAt.localeCompare(a.calledAt));
  const seen = new Set<string>();
  const out: OutcomeCallRow[] = [];
  for (const row of sorted) {
    const key = `${row.threadKey}\u0000${row.stateSha256}\u0000${row.modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

export function outcomeAgreementReport(
  rows: readonly OutcomeCallRow[],
  options: { threshold?: number; regexModelId?: string } = {},
): OutcomeAgreementReport {
  const threshold = options.threshold ?? 0.5;
  const regexModelId = options.regexModelId ?? OUTCOME_REGEX_MODEL_ID;
  const latest = latestRows(rows);
  const regexByReply = new Map<string, OutcomeCallRow>();
  for (const row of latest) {
    if (row.modelId !== regexModelId) continue;
    regexByReply.set(`${row.threadKey}\u0000${row.stateSha256}`, row);
  }
  const modelIds = [...new Set(latest.map((row) => row.modelId))].filter(
    (id) => id !== regexModelId,
  );
  const models: OutcomeAgreementReport["models"] = {};
  let paired = 0;
  const pairedReplies = new Set<string>();
  for (const modelId of modelIds) {
    const labels = {} as Record<OutcomeLabel, OutcomeAgreementLabel>;
    for (const label of OUTCOME_LABELS) {
      labels[label] = {
        n: 0,
        agreed: 0,
        rate: null,
        regexTrue: 0,
        modelTrue: 0,
        modelOnly: 0,
        regexOnly: 0,
      };
    }
    let comparisons = 0;
    let overallAgreed = 0;
    for (const row of latest) {
      if (row.modelId !== modelId) continue;
      const key = `${row.threadKey}\u0000${row.stateSha256}`;
      const regexRow = regexByReply.get(key);
      if (!regexRow) continue;
      pairedReplies.add(key);
      for (const label of OUTCOME_LABELS) {
        const regexBool = booleanProbability(regexRow.probabilities[label], threshold);
        const modelBool = booleanProbability(row.probabilities[label], threshold);
        if (regexBool === null || modelBool === null) continue;
        const entry = labels[label];
        entry.n += 1;
        if (regexBool === modelBool) entry.agreed += 1;
        if (regexBool) entry.regexTrue += 1;
        if (modelBool) entry.modelTrue += 1;
        if (modelBool && !regexBool) entry.modelOnly += 1;
        if (regexBool && !modelBool) entry.regexOnly += 1;
        comparisons += 1;
        if (regexBool === modelBool) overallAgreed += 1;
      }
    }
    for (const label of OUTCOME_LABELS) {
      const entry = labels[label];
      entry.rate = entry.n > 0 ? entry.agreed / entry.n : null;
    }
    models[modelId] = {
      labels,
      overall: {
        comparisons,
        agreed: overallAgreed,
        rate: comparisons > 0 ? overallAgreed / comparisons : null,
      },
    };
  }
  paired = pairedReplies.size;
  return { paired, models };
}
