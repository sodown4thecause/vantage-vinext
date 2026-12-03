/**
 * "Why I stopped" summary (docs/superpowers/plans/2026-12-03-workspace-hero-cards.md).
 *
 * Pure aggregator over gate outcomes the caller already holds: no model calls,
 * no DB, no env, no React. Three buckets, and they never blend:
 *
 * - error    — the gate could not check the thread (fail-open: it was shown).
 *              Never a skip, never counted under a skip reason.
 * - exploration — a would-skip kept visible by the permanent ~10% slice. It was
 *              not held back, so it is listed for review, not tallied as a skip.
 * - skip     — a real hold-back, grouped under the closed 4-value SkipReason.
 *
 * Anything else (a plain surface, including a shadow-mode would-skip) is only
 * counted as checked.
 */

import {
  SKIP_REASONS,
  isSkipReason,
  type GatePlatform,
  type GateResult,
  type SkipReason,
} from "@/lib/gate/abstention-gate";

export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
  "already-answered": "Already answered",
  "no-concrete-opening": "No concrete opening",
  "nothing-new-from-this-founder": "Nothing new from you",
  "insufficient-evidence": "Not enough evidence",
};

export const EXPLORATION_CHECK_LABEL = "Exploration check — did I miss this?";

/** One thread's gate outcome, as a caller of evaluateAbstentionGate holds it. */
export type AbstentionRecord = {
  platform: GatePlatform;
  community: string;
  threadId: string;
  title?: string;
  result: GateResult;
};

export type AbstentionLine = {
  /** `${platform}:${community}:${threadId}` — unique per thread; usable as a list key. */
  key: string;
  title: string;
  platform: GatePlatform;
  community: string;
  /** On an exploration line: the reason it would have been held back for. */
  reason: SkipReason | null;
  rule: string | null;
  rationale: string;
};

export type AbstentionError = AbstentionLine & { errorReason: string };

export type AbstentionSummary = {
  /** Records considered, including plain surfaces. */
  checked: number;
  /** Real skips only. Errors and exploration checks are never part of this. */
  skipTotal: number;
  /** All four reasons in SKIP_REASONS order, even when empty: the enum stays closed. */
  skips: { reason: SkipReason; label: string; items: AbstentionLine[] }[];
  errors: AbstentionError[];
  exploration: AbstentionLine[];
};

function line(record: AbstentionRecord): AbstentionLine {
  const { platform, community, threadId, result } = record;
  return {
    key: `${platform}:${community}:${threadId}`,
    title: record.title?.trim() || "Untitled thread",
    platform,
    community,
    reason: result.reason,
    rule: result.rule,
    rationale: result.rationale,
  };
}

export function summarizeAbstentions(records: readonly AbstentionRecord[]): AbstentionSummary {
  const skips = SKIP_REASONS.map((reason) => ({
    reason,
    label: SKIP_REASON_LABELS[reason],
    items: [] as AbstentionLine[],
  }));
  const errors: AbstentionError[] = [];
  const exploration: AbstentionLine[] = [];

  for (const record of records) {
    const { result } = record;
    if (result.gateStatus === "error") {
      errors.push({ ...line(record), errorReason: result.errorReason ?? "unknown error" });
    } else if (result.explorationFlag) {
      exploration.push(line(record));
    } else if (result.gateStatus === "skip") {
      // The enum is closed: an off-enum reason is filed as insufficient evidence
      // (the gate's own coercion), never dropped and never a fifth bucket.
      const reason = isSkipReason(result.reason) ? result.reason : "insufficient-evidence";
      skips[SKIP_REASONS.indexOf(reason)].items.push({ ...line(record), reason });
    }
  }

  return {
    checked: records.length,
    skipTotal: skips.reduce((total, group) => total + group.items.length, 0),
    skips,
    errors,
    exploration,
  };
}
