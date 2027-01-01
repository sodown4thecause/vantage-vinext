import type { DecisionRule, Verdict } from "./types";

const EPSILON = 1e-9;

export type VerdictInput = {
  n: number;
  baseline: number | null;
  variant: number | null;
  criticalRegressions: number;
};

/** The rule is fixed before the run; a payload or model never supplies its own verdict. */
export function decideVerdict(rule: DecisionRule, result: VerdictInput): Verdict {
  if (result.criticalRegressions > (rule.maxCritical ?? 0)) return "loss";
  const { baseline, variant } = result;
  if (baseline === null || variant === null || !Number.isFinite(baseline) || !Number.isFinite(variant)) {
    return "inconclusive";
  }
  if (result.n < rule.minN) return "inconclusive";
  const improvement = rule.direction === "higher" ? variant - baseline : baseline - variant;
  if (improvement + EPSILON >= rule.minDelta) return "win";
  if (improvement - EPSILON <= -rule.minDelta) return "loss";
  return "inconclusive";
}

export const PROMOTION_WINDOW_DAYS = 28;
export const PROMOTION_WINS = 3;
/** Share of a run's items that no earlier counted run has used. */
const NEW_ITEMS = 0.8;

export type PromotionRun = {
  runDay: string;
  verdict: Verdict | null;
  n: number;
  criticalRegressions: number;
  /** Keys of the threads, posts or topics the run used. Null means unknown, which never counts. */
  items: readonly string[] | null;
};

/**
 * 20 runs a day for 30 days is about 600 looks, so single wins happen by
 * chance. A candidate needs its last three runs on different data to all win,
 * on three days. A run on mostly seen data is skipped, an undecided one on new
 * data or any loss starts the count again. It still needs the blind eval, the
 * lift gate in lib/learning and Liam's approval before anything changes.
 * Pass the history in the order the runs happened.
 */
export function promotionCandidate(history: readonly PromotionRun[], minN: number, asOf: string): boolean {
  const from = new Date(`${asOf}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - (PROMOTION_WINDOW_DAYS - 1));
  const start = from.toISOString().slice(0, 10);
  const seen = new Set<string>();
  let wins = 0;
  let lastDay = "";
  for (const run of [...history].sort((a, b) => a.runDay.localeCompare(b.runDay))) {
    if (run.runDay < start || run.runDay > asOf) continue;
    if (run.verdict === "loss" || run.criticalRegressions > 0) {
      wins = 0;
      for (const item of run.items ?? []) seen.add(item);
      continue;
    }
    // Too small to decide anything, so its data can still count later.
    if (!run.verdict || run.n < minN || !run.items?.length) continue;
    const fresh = run.items.filter((item) => !seen.has(item)).length;
    if (fresh < run.items.length * NEW_ITEMS) continue;
    // One win a day counts; an undecided run on new data still starts the count again.
    if (run.verdict === "win" && run.runDay === lastDay) continue;
    for (const item of run.items) seen.add(item);
    lastDay = run.runDay;
    wins = run.verdict === "win" ? wins + 1 : 0;
  }
  return wins >= PROMOTION_WINS;
}
