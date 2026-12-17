/**
 * Deterministic grouping, holdout freeze, leakage guards, exclusions and
 * deletion for the #144 developer benchmark.
 *
 * Pure/offline: no I/O, no network, no mutation of inputs. All grouping and
 * freezing is order-independent so a rerun or different input order produces
 * the same split.
 */

export const UNSEEN_TARGET = 80;

export interface GroupableCase {
  id: string;
  source: string;
  threadId: string;
  publishedAt: string;
  duplicateGroup?: string | null;
  crossPostOf?: string | null;
  relatedIds?: string[];
}

export interface RelatedGroup {
  key: string;
  ids: string[];
  newestPublishedAt: string;
}

function fail(reason: string): never {
  throw new Error(`benchmark-split: ${reason}`);
}

/**
 * Group duplicates, cross-posts, related conversations and comments on the
 * same source thread. Group membership is transitive and sorted for stable
 * output.
 */
export function groupRelatedCases(cases: readonly GroupableCase[]): RelatedGroup[] {
  const byId = new Map<string, number>();
  const ids: string[] = [];
  for (let i = 0; i < cases.length; i += 1) {
    const id = cases[i].id;
    if (byId.has(id)) fail(`duplicate case id ${id}`);
    byId.set(id, i);
    ids.push(id);
  }

  const parent = cases.map((_, i) => i);
  const find = (i: number): number => {
    let cur = i;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };
  const indexOf = (id: string): number => {
    const idx = byId.get(id);
    if (idx === undefined) fail(`dangling related case reference ${id}`);
    return idx;
  };

  const byDupGroup = new Map<string, number>();
  const byThread = new Map<string, number>();
  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i];
    if (c.duplicateGroup) {
      const first = byDupGroup.get(c.duplicateGroup);
      if (first === undefined) byDupGroup.set(c.duplicateGroup, i);
      else union(first, i);
    }
    const threadKey = `${c.source}\u0000${c.threadId}`;
    const firstThread = byThread.get(threadKey);
    if (firstThread === undefined) byThread.set(threadKey, i);
    else union(firstThread, i);
    if (c.crossPostOf) union(i, indexOf(c.crossPostOf));
    for (const rel of c.relatedIds ?? []) union(i, indexOf(rel));
  }

  const buckets = new Map<number, number[]>();
  for (let i = 0; i < cases.length; i += 1) {
    const root = find(i);
    const bucket = buckets.get(root);
    if (bucket) bucket.push(i);
    else buckets.set(root, [i]);
  }

  const groups: RelatedGroup[] = [];
  for (const members of buckets.values()) {
    const memberIds = members.map((i) => cases[i].id).sort();
    const newest = members
      .map((i) => cases[i].publishedAt)
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    groups.push({ key: "", ids: memberIds, newestPublishedAt: newest });
  }
  groups.sort((a, b) => (a.ids[0] < b.ids[0] ? -1 : a.ids[0] > b.ids[0] ? 1 : 0));
  groups.forEach((g, i) => {
    g.key = `group-${String(i + 1).padStart(3, "0")}`;
  });
  return groups;
}

export interface FreezeResult {
  target: number;
  achieved: number;
  fulfilled: boolean;
  overshoot: boolean;
  shortfall: number;
  frozenIds: string[];
  unfrozenIds: string[];
  frozenGroups: string[][];
  splitByCaseId: Record<string, "unseen" | "development">;
}

/**
 * Freeze the newest cases as unseen, whole related groups at a time. Groups
 * are ordered by their newest member; ties break by group id so the split is
 * reproducible.
 */
export function freezeNewest(
  cases: readonly GroupableCase[],
  target = UNSEEN_TARGET,
): FreezeResult {
  if (!Number.isInteger(target) || target <= 0) fail("invalid freeze target");
  const groups = groupRelatedCases(cases).sort((a, b) => {
    const dateDiff = Date.parse(b.newestPublishedAt) - Date.parse(a.newestPublishedAt);
    if (dateDiff !== 0) return dateDiff;
    return a.ids[0] < b.ids[0] ? -1 : a.ids[0] > b.ids[0] ? 1 : 0;
  });

  const frozenSet = new Set<string>();
  const frozenGroups: string[][] = [];
  for (const group of groups) {
    if (frozenSet.size >= target) break;
    frozenGroups.push(group.ids);
    for (const id of group.ids) frozenSet.add(id);
  }

  const frozenIds = [...frozenSet].sort();
  const unfrozenIds = cases
    .map((c) => c.id)
    .filter((id) => !frozenSet.has(id))
    .sort();
  const splitByCaseId: Record<string, "unseen" | "development"> = {};
  for (const c of cases) {
    splitByCaseId[c.id] = frozenSet.has(c.id) ? "unseen" : "development";
  }
  const achieved = frozenIds.length;
  return {
    target,
    achieved,
    fulfilled: achieved >= target,
    overshoot: achieved > target,
    shortfall: Math.max(0, target - achieved),
    frozenIds,
    unfrozenIds,
    frozenGroups,
    splitByCaseId,
  };
}

/** Groups with at least one frozen and one non-frozen id. */
export function findGroupLeakage(
  cases: readonly GroupableCase[],
  frozenIds: readonly string[],
): string[][] {
  const frozen = new Set(frozenIds);
  const leaked: string[][] = [];
  for (const group of groupRelatedCases(cases)) {
    const frozenCount = group.ids.filter((id) => frozen.has(id)).length;
    if (frozenCount > 0 && frozenCount < group.ids.length) leaked.push(group.ids);
  }
  return leaked;
}

export type HoldoutUsage = "retrieval" | "tuning" | "learned-example";

export interface HoldoutGuard {
  isFrozen(id: string): boolean;
  assertAllowed(ids: readonly string[], usage: HoldoutUsage): void;
  filterAllowed(ids: readonly string[], usage: HoldoutUsage): string[];
}

/** Fail-closed guard: frozen holdout ids can never enter retrieval/tuning. */
export function createHoldoutGuard(frozenIds: readonly string[]): HoldoutGuard {
  const frozen = new Set(frozenIds);
  const assertAllowed = (ids: readonly string[], usage: HoldoutUsage): void => {
    for (const id of ids) {
      if (frozen.has(id)) {
        fail(`holdout-leakage: ${usage} may not use frozen holdout case ${id}`);
      }
    }
  };
  return {
    isFrozen: (id) => frozen.has(id),
    assertAllowed,
    filterAllowed: (ids) => ids.filter((id) => !frozen.has(id)),
  };
}

export interface ExclusionLike {
  caseId: string | null;
  sourceKey: { source: string; threadId: string } | null;
  reason: string;
  note?: string;
  recordedAt: string;
}

export interface DeletionRequestLike {
  caseId: string | null;
  sourceKey: { source: string; threadId: string } | null;
  requestedAt: string;
  reason: string;
  status: string;
}

export interface DeletionLedgerEntry {
  caseId: string | null;
  sourceKey: { source: string; threadId: string } | null;
  requestedAt: string;
  reason: string;
  status: string;
  tombstoned: true;
  deletedIds: string[];
}

function matchesTarget(
  c: { id: string; source: string; threadId: string },
  target: { caseId: string | null; sourceKey: { source: string; threadId: string } | null },
): boolean {
  if (target.caseId && c.id === target.caseId) return true;
  if (
    target.sourceKey &&
    c.source === target.sourceKey.source &&
    c.threadId === target.sourceKey.threadId
  ) {
    return true;
  }
  return false;
}

export function applyExclusions<T extends GroupableCase>(
  cases: readonly T[],
  exclusions: readonly ExclusionLike[],
): { kept: T[]; excluded: T[]; unmatched: ExclusionLike[] } {
  const excludedIds = new Set<string>();
  const unmatched: ExclusionLike[] = [];
  for (const exclusion of exclusions) {
    let matched = false;
    for (const c of cases) {
      if (matchesTarget(c, exclusion)) {
        excludedIds.add(c.id);
        matched = true;
      }
    }
    if (!matched) unmatched.push(exclusion);
  }
  return {
    kept: cases.filter((c) => !excludedIds.has(c.id)),
    excluded: cases.filter((c) => excludedIds.has(c.id)),
    unmatched,
  };
}

/**
 * Delete a case and its full related group (duplicates, cross-posts, other
 * comments on the same thread) so deleted material cannot survive in a
 * derivative row. Ledger entries retain identifiers/reasons only, never text.
 */
export function applyDeletions<T extends GroupableCase>(
  cases: readonly T[],
  deletions: readonly DeletionRequestLike[],
): {
  remaining: T[];
  deletedIds: string[];
  ledger: DeletionLedgerEntry[];
} {
  const groups = groupRelatedCases(cases);
  const groupById = new Map<string, string[]>();
  for (const group of groups) {
    for (const id of group.ids) groupById.set(id, group.ids);
  }
  const toDelete = new Set<string>();
  const ledger: DeletionLedgerEntry[] = [];
  for (const deletion of deletions) {
    const deletedHere = new Set<string>();
    for (const c of cases) {
      if (matchesTarget(c, deletion)) {
        const group = groupById.get(c.id) ?? [c.id];
        for (const id of group) {
          toDelete.add(id);
          deletedHere.add(id);
        }
      }
    }
    ledger.push({
      caseId: deletion.caseId,
      sourceKey: deletion.sourceKey,
      requestedAt: deletion.requestedAt,
      reason: deletion.reason,
      status: deletion.status,
      tombstoned: true,
      deletedIds: [...deletedHere].sort(),
    });
  }
  return {
    remaining: cases.filter((c) => !toDelete.has(c.id)),
    deletedIds: [...toDelete].sort(),
    ledger,
  };
}

export function assertOldCasesSeparate(
  freshCases: readonly { id: string }[],
  oldCases: readonly { id: string; corpus?: string }[],
): void {
  const freshIds = new Set(freshCases.map((c) => c.id));
  for (const oldCase of oldCases) {
    if (freshIds.has(oldCase.id)) {
      fail(`old-case-overlap: old case ${oldCase.id} also exists in fresh cases`);
    }
    if (oldCase.corpus !== undefined && oldCase.corpus !== "old") {
      fail(`old-case-corpus-invalid: ${oldCase.id} is not marked as old`);
    }
  }
}

export function splitFreshAndOld<
  F extends { id: string; corpus?: string },
  O extends { id: string; corpus?: string },
>(freshCases: readonly F[], oldCases: readonly O[]): { fresh: F[]; oldCases: O[] } {
  assertOldCasesSeparate(freshCases, oldCases);
  return {
    fresh: [...freshCases],
    oldCases: [...oldCases],
  };
}
