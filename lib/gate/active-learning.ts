import {
  DEFAULT_GATE_THRESHOLD,
  GATE_QUESTION_IDS,
  type GateQuestionId,
  type GateThresholdMap,
} from "./thresholds";

/**
 * Learning loop #197: active learning, uncertain threads first.
 *
 * A pick is "help the gate" when any gate probability sits within ±0.1 of its
 * active threshold. Flagged picks sort first, capped at 2 per day so the
 * inbox stays useful, and the queue tracks how many flagged picks got a choice.
 */

export const GATE_UNCERTAINTY_BAND = 0.1;
export const DAILY_HELP_GATE_CAP = 2;

export type GateProbabilities = Partial<Record<GateQuestionId, number>>;

/**
 * The shadow gate stores its probabilities inside the rationale string
 * (`alreadyAnswered=0.100, liveOpening=0.900, ...`). Parse those numbers back
 * without storing thread text or adding a pending column to scan_picks.
 */
export function parseGateProbabilities(
  rationale: string | null | undefined,
): GateProbabilities {
  const out: GateProbabilities = {};
  if (!rationale) return out;
  for (const question of GATE_QUESTION_IDS) {
    const match = new RegExp(`\\b${question}=([0-9]*\\.?[0-9]+)`).exec(rationale);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 1) out[question] = value;
  }
  return out;
}

export function isGateUncertain(
  probabilities: GateProbabilities,
  thresholds: GateThresholdMap = {},
  band: number = GATE_UNCERTAINTY_BAND,
): boolean {
  for (const question of GATE_QUESTION_IDS) {
    const probability = probabilities[question];
    if (probability === undefined) continue;
    const threshold = thresholds[question] ?? DEFAULT_GATE_THRESHOLD;
    if (Math.abs(probability - threshold) <= band + 1e-9) return true;
  }
  return false;
}

export type HelpGateCandidate = {
  rank: number;
  gateRationale?: string | null;
  action?: string | null;
};

export type HelpGatePick<T> = T & { helpGate: boolean };

/**
 * Flag uncertain picks, sort them first (stable by rank inside each group),
 * and cap how many can be flagged in a day. `alreadyFlaggedToday` lets a later
 * queue on the same UTC day use the remaining budget.
 */
export function applyHelpGate<T extends HelpGateCandidate>(
  picks: readonly T[],
  options: {
    thresholds?: GateThresholdMap | ((pick: T) => GateThresholdMap);
    band?: number;
    maxFlagged?: number;
    alreadyFlaggedToday?: number;
  } = {},
): Array<HelpGatePick<T>> {
  const band = options.band ?? GATE_UNCERTAINTY_BAND;
  const maxFlagged = options.maxFlagged ?? DAILY_HELP_GATE_CAP;
  const already = Math.max(0, options.alreadyFlaggedToday ?? 0);
  let remaining = Math.max(0, maxFlagged - already);
  const ordered = [...picks].sort((a, b) => a.rank - b.rank);
  const flagged: Array<HelpGatePick<T>> = [];
  const rest: Array<HelpGatePick<T>> = [];
  for (const pick of ordered) {
    const thresholds =
      typeof options.thresholds === "function"
        ? options.thresholds(pick)
        : options.thresholds;
    const uncertain =
      remaining > 0 &&
      isGateUncertain(parseGateProbabilities(pick.gateRationale), thresholds, band);
    const helpGate = uncertain;
    if (helpGate) remaining -= 1;
    (helpGate ? flagged : rest).push({ ...pick, helpGate });
  }
  return [...flagged, ...rest];
}

export function summarizeHelpGate(
  picks: readonly (HelpGateCandidate & { helpGate?: boolean })[],
): { flagged: number; decided: number } {
  let flagged = 0;
  let decided = 0;
  for (const pick of picks) {
    if (!pick.helpGate) continue;
    flagged += 1;
    if (pick.action) decided += 1;
  }
  return { flagged, decided };
}
