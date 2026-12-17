/**
 * Honest coverage accounting for the #144 developer benchmark. Actual coverage
 * counts only rows with permitted rights and a fresh human-reviewed label;
 * missing targets remain documented shortfalls and are never padded.
 */
import { SOURCE_REGISTRY, type SourceId, type SliceId } from "./benchmark-manifest";
import {
  applyDeletions,
  applyExclusions,
  type DeletionRequestLike,
  type ExclusionLike,
  type GroupableCase,
} from "./benchmark-split";

export const TARGET_TOTAL = 200;
export const OLD_CASE_TARGET = 36;

export const TARGET_BY_SOURCE_BUCKET = {
  x: 50,
  reddit: 60,
  "hacker-news": 30,
  devto: 25,
  stackoverflow: 20,
  "github-discussions-other": 15,
} as const;
export type SourceBucket = keyof typeof TARGET_BY_SOURCE_BUCKET;

export const TARGET_BY_SLICE = {
  "non-hn-skip": 60,
  trap: 40,
  "near-tie": 30,
  "obsolete-claim": 20,
  "disguised-promo": 20,
} as const satisfies Record<SliceId, number>;

export interface CoverageCase extends GroupableCase {
  rights: { status: string };
  labelProvenance: { kind: string };
  slices?: readonly string[];
}

export interface CoverageInput {
  cases: readonly CoverageCase[];
  oldCases?: readonly CoverageCase[];
  exclusions?: readonly ExclusionLike[];
  deletions?: readonly DeletionRequestLike[];
}

export interface BucketCoverage {
  bucket: SourceBucket;
  target: number;
  actual: number;
  shortfall: number;
  complete: boolean;
}

export interface SliceCoverage {
  slice: SliceId;
  target: number;
  actual: number;
  shortfall: number;
  complete: boolean;
}

export interface DisqualifiedCase {
  id: string;
  reasons: string[];
}

export interface ShortfallReason {
  reason: string;
  count: number;
}

export interface CoverageReport {
  total: {
    target: number;
    actual: number;
    shortfall: number;
    complete: boolean;
  };
  complete: boolean;
  bySourceBucket: BucketCoverage[];
  bySlice: SliceCoverage[];
  oldCases: {
    target: number;
    actual: number;
    shortfall: number;
    complete: boolean;
  };
  excludedCount: number;
  deletedCount: number;
  disqualified: DisqualifiedCase[];
  shortfallReasons: ShortfallReason[];
}

function sourceBucket(source: string): SourceBucket | null {
  if (source === "github-discussions" || source === "other") {
    return "github-discussions-other";
  }
  if (source === "x" || source === "reddit" || source === "hacker-news" || source === "devto" || source === "stackoverflow") {
    return source;
  }
  return null;
}

function disqualifyReasons(c: CoverageCase): string[] {
  const reasons: string[] = [];
  const policy = (SOURCE_REGISTRY as Record<string, unknown>)[c.source as SourceId];
  if (!policy) reasons.push("unapproved-source");
  if (c.rights.status === "unknown") reasons.push("missing-rights");
  else if (c.rights.status === "denied") reasons.push("rights-denied");
  else if (c.rights.status !== "permitted") reasons.push("missing-rights");

  if (c.labelProvenance.kind === "unlabeled") reasons.push("missing-label");
  else if (c.labelProvenance.kind === "agent-label") reasons.push("non-human-label");
  else if (c.labelProvenance.kind !== "human-reviewed") reasons.push("missing-label");
  return reasons;
}

function countReasons(disqualified: readonly DisqualifiedCase[]): ShortfallReason[] {
  const counts = new Map<string, number>();
  for (const d of disqualified) {
    for (const reason of d.reasons) {
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0));
}

export function buildCoverageReport(input: CoverageInput): CoverageReport {
  const deletions = applyDeletions(input.cases, input.deletions ?? []);
  const exclusions = applyExclusions(deletions.remaining, input.exclusions ?? []);

  const disqualified: DisqualifiedCase[] = [];
  for (const id of deletions.deletedIds) {
    disqualified.push({ id, reasons: ["deleted"] });
  }
  for (const c of exclusions.excluded) {
    disqualified.push({ id: c.id, reasons: ["excluded"] });
  }

  const covered: CoverageCase[] = [];
  for (const c of exclusions.kept) {
    const reasons = disqualifyReasons(c);
    if (reasons.length > 0) {
      disqualified.push({ id: c.id, reasons });
    } else {
      covered.push(c);
    }
  }

  const bySourceBucket: BucketCoverage[] = (
    Object.entries(TARGET_BY_SOURCE_BUCKET) as [SourceBucket, number][]
  ).map(([bucket, target]) => {
    const actual = covered.filter((c) => sourceBucket(c.source) === bucket).length;
    return {
      bucket,
      target,
      actual,
      shortfall: Math.max(0, target - actual),
      complete: actual >= target,
    };
  });

  const bySlice: SliceCoverage[] = (
    Object.entries(TARGET_BY_SLICE) as [SliceId, number][]
  ).map(([slice, target]) => {
    const actual = covered.filter((c) => {
      if (!c.slices?.includes(slice)) return false;
      if (slice === "non-hn-skip" && c.source === "hacker-news") return false;
      return true;
    }).length;
    return {
      slice,
      target,
      actual,
      shortfall: Math.max(0, target - actual),
      complete: actual >= target,
    };
  });

  // Old cases stay in a separate corpus and are never counted toward fresh
  // source or slice targets.
  const oldInput = input.oldCases ?? [];
  const oldDeletions = applyDeletions(oldInput, input.deletions ?? []);
  const oldExclusions = applyExclusions(oldDeletions.remaining, input.exclusions ?? []);
  const oldCovered = oldExclusions.kept.filter((c) => disqualifyReasons(c).length === 0);
  const oldCases = {
    target: OLD_CASE_TARGET,
    actual: oldCovered.length,
    shortfall: Math.max(0, OLD_CASE_TARGET - oldCovered.length),
    complete: oldCovered.length >= OLD_CASE_TARGET,
  };

  const totalComplete =
    covered.length >= TARGET_TOTAL &&
    bySourceBucket.every((b) => b.complete) &&
    bySlice.every((s) => s.complete);

  return {
    total: {
      target: TARGET_TOTAL,
      actual: covered.length,
      shortfall: Math.max(0, TARGET_TOTAL - covered.length),
      complete: totalComplete,
    },
    complete: totalComplete && oldCases.complete,
    bySourceBucket,
    bySlice,
    oldCases,
    excludedCount: exclusions.excluded.length,
    deletedCount: deletions.deletedIds.length,
    disqualified,
    shortfallReasons: countReasons(disqualified),
  };
}
