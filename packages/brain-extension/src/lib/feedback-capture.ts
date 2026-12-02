/**
 * Closed feedback capture for the lead-magnet brief. Skip reasons are a fixed
 * four-value set; founder edits are captured as a before/after diff with an
 * optional one-line "why"; the shadow gate is a pure quality check that renders
 * nothing (zero UI clutter).
 */
import type { Brief } from "./brief-contract";

export enum SkipReason {
  AlreadyAnswered = "already-answered",
  NoConcreteOpening = "no-concrete-opening",
  NothingNewFromThisFounder = "nothing-new-from-this-founder",
  InsufficientEvidence = "insufficient-evidence",
}

export const SKIP_REASON_VALUES: readonly SkipReason[] = [
  SkipReason.AlreadyAnswered,
  SkipReason.NoConcreteOpening,
  SkipReason.NothingNewFromThisFounder,
  SkipReason.InsufficientEvidence,
];

export function isSkipReason(value: unknown): value is SkipReason {
  return (
    typeof value === "string" &&
    (SKIP_REASON_VALUES as readonly string[]).includes(value)
  );
}

export function parseSkipReason(value: unknown): SkipReason | undefined {
  return isSkipReason(value) ? value : undefined;
}

export interface EditDiff {
  before: string;
  after: string;
  /** Optional one-line why. Unexplained discards stay unlabeled. */
  why?: string;
}

export function captureEditDiff(before: string, after: string, why?: string): EditDiff {
  const trimmed = why?.trim();
  return trimmed
    ? { before, after, why: trimmed }
    : { before, after };
}

/** A discard is a real change (before !== after) with no recorded reason. */
export function isUnexplainedDiscard(diff: EditDiff): boolean {
  return diff.before !== diff.after && !diff.why;
}

/** The human-readable label, or undefined when the discard is unexplained. */
export function editDiffLabel(diff: EditDiff): string | undefined {
  return diff.why;
}

export interface ShadowGateResult {
  passed: boolean;
  failures: string[];
}

/**
 * Silent quality gate: verifies the brief is structurally 1/1/1 and free of a
 * product mention, without rendering anything. Returns structured data only.
 */
export function shadowGateCheck(brief: Brief, productName?: string): ShadowGateResult {
  const failures: string[] = [];

  if (!brief.suggestedQuestion?.trim()) failures.push("missing-question");
  if (!brief.supportingPassage?.text?.trim()) failures.push("missing-passage");
  if (!brief.supportingPassage?.source?.trim()) failures.push("missing-attribution");
  if (!brief.community?.name) failures.push("missing-community");

  if (productName?.trim()) {
    const haystack = [
      brief.suggestedQuestion ?? "",
      brief.supportingPassage?.text ?? "",
      brief.supportingPassage?.conditions ?? "",
      brief.community?.reason ?? "",
    ].join("\n");
    if (new RegExp(`\\b${productName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(haystack)) {
      failures.push("product-mention");
    }
  }

  return { passed: failures.length === 0, failures };
}
