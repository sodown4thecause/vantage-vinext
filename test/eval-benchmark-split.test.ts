import { describe, expect, it } from "vitest";
import {
  UNSEEN_TARGET,
  applyDeletions,
  applyExclusions,
  assertOldCasesSeparate,
  createHoldoutGuard,
  findGroupLeakage,
  freezeNewest,
  groupRelatedCases,
  splitFreshAndOld,
} from "@/lib/eval/benchmark-split";
import { T0, isoDaysAfter, makeCase, makeOldCases } from "./helpers/eval-fixtures";

function datedCases(count: number, prefix = "c"): ReturnType<typeof makeCase>[] {
  return Array.from({ length: count }, (_, i) =>
    makeCase({
      id: `${prefix}-${String(i + 1).padStart(3, "0")}`,
      source: "reddit",
      threadId: `thread-${prefix}-${i + 1}`,
      // Newest first by index: c-001 is newest.
      publishedAt: isoDaysAfter(T0, -i),
      collectedAt: isoDaysAfter(T0, 1),
    }),
  );
}

describe("grouping duplicates, cross-posts and related conversations", () => {
  it("groups by duplicateGroup, crossPostOf, relatedIds and shared thread identity", () => {
    const cases = [
      makeCase({ id: "a", duplicateGroup: "dup-1" }),
      makeCase({ id: "b", duplicateGroup: "dup-1" }),
      makeCase({ id: "c", crossPostOf: "a" }),
      makeCase({ id: "d", relatedIds: ["b"] }),
      makeCase({ id: "e", threadId: "shared-thread", parentId: "p1" }),
      makeCase({ id: "f", threadId: "shared-thread", parentId: "p2" }),
      makeCase({ id: "g" }),
    ];
    const groups = groupRelatedCases(cases);
    const groupsWith = (id: string) =>
      groups.find((g) => g.ids.includes(id))?.ids ?? [];
    expect(groupsWith("a")).toEqual(["a", "b", "c", "d"]);
    expect(groupsWith("e")).toEqual(["e", "f"]);
    expect(groupsWith("g")).toEqual(["g"]);
  });

  it("is deterministic under input reordering", () => {
    const cases = [
      makeCase({ id: "a", duplicateGroup: "dup-1" }),
      makeCase({ id: "b", duplicateGroup: "dup-1" }),
      makeCase({ id: "c", relatedIds: ["a"] }),
      makeCase({ id: "d" }),
    ];
    const forward = groupRelatedCases(cases);
    const reversed = groupRelatedCases([...cases].reverse());
    expect(reversed).toEqual(forward);
  });

  it("throws on dangling related case references instead of silently leaking groups", () => {
    expect(() =>
      groupRelatedCases([makeCase({ id: "a", crossPostOf: "missing" })]),
    ).toThrow();
    expect(() =>
      groupRelatedCases([makeCase({ id: "a", relatedIds: ["missing"] })]),
    ).toThrow();
  });
});

describe("freeze newest 80 as unseen with atomic groups", () => {
  it("pins the unseen target at 80", () => {
    expect(UNSEEN_TARGET).toBe(80);
  });

  it("freezes exactly the newest 80 independent cases and keeps 10 oldest for development", () => {
    const cases = datedCases(90);
    const result = freezeNewest(cases);
    expect(result.target).toBe(80);
    expect(result.achieved).toBe(80);
    expect(result.fulfilled).toBe(true);
    expect(result.frozenIds).toHaveLength(80);
    expect(result.frozenIds).toContain("c-001");
    expect(result.frozenIds).not.toContain("c-081");
    expect(result.unfrozenIds).toEqual(
      Array.from({ length: 10 }, (_, i) => `c-${String(i + 81).padStart(3, "0")}`),
    );
    expect(result.splitByCaseId["c-001"]).toBe("unseen");
    expect(result.splitByCaseId["c-090"]).toBe("development");
  });

  it("freezes a whole related group even if it pushes past 80, never splitting a group", () => {
    const cases = datedCases(85);
    // The 80th newest case (c-080) is grouped with c-081 and c-082: freezing
    // the group stops at 82 and leaves c-083..c-085 for development.
    cases[79].relatedIds = ["c-081", "c-082"];
    const result = freezeNewest(cases);
    expect(result.frozenIds).toContain("c-080");
    expect(result.frozenIds).toContain("c-081");
    expect(result.frozenIds).toContain("c-082");
    expect(result.achieved).toBe(82);
    expect(result.overshoot).toBe(true);
    expect(result.unfrozenIds).toEqual(["c-083", "c-084", "c-085"]);
    expect(findGroupLeakage(cases, result.frozenIds)).toEqual([]);
  });

  it("is reproducible regardless of input order", () => {
    const cases = [
      ...datedCases(85),
      makeCase({
        id: "dup-extra",
        publishedAt: isoDaysAfter(T0, -70),
        duplicateGroup: "dup-1",
      }),
    ];
    cases[0].duplicateGroup = "dup-1";
    const a = freezeNewest(cases);
    const b = freezeNewest([...cases].reverse());
    const c = freezeNewest([...cases].sort(() => 0.5 - 0.5));
    expect(b.frozenIds).toEqual(a.frozenIds);
    expect(c.frozenIds).toEqual(a.frozenIds);
    expect(b.frozenGroups).toEqual(a.frozenGroups);
  });

  it("documents a shortfall when fewer than 80 fresh cases exist", () => {
    const result = freezeNewest(datedCases(12));
    expect(result.achieved).toBe(12);
    expect(result.fulfilled).toBe(false);
    expect(result.target).toBe(80);
    expect(result.unfrozenIds).toEqual([]);
    expect(result.shortfall).toBe(68);
  });
});

describe("holdout exclusion, reviewer/tuning leakage guard", () => {
  it("blocks frozen ids from retrieval, tuning and learned examples", () => {
    const cases = datedCases(90);
    const freeze = freezeNewest(cases);
    const guard = createHoldoutGuard(freeze.frozenIds);
    expect(guard.isFrozen("c-001")).toBe(true);
    expect(guard.isFrozen("c-090")).toBe(false);
    expect(guard.filterAllowed(["c-001", "c-081", "c-090"], "retrieval")).toEqual([
      "c-081",
      "c-090",
    ]);
    expect(() => guard.assertAllowed(["c-005"], "retrieval")).toThrow(
      /holdout/i,
    );
    expect(() => guard.assertAllowed(["c-005"], "tuning")).toThrow(/holdout/i);
    expect(() =>
      guard.assertAllowed(["c-005"], "learned-example"),
    ).toThrow(/holdout/i);
    expect(() => guard.assertAllowed(["c-090"], "tuning")).not.toThrow();
  });

  it("detects any group that crosses the frozen/unfrozen boundary", () => {
    const cases = [
      makeCase({ id: "a", duplicateGroup: "g" }),
      makeCase({ id: "b", duplicateGroup: "g" }),
    ];
    expect(findGroupLeakage(cases, ["a"])).toEqual([["a", "b"]]);
    expect(findGroupLeakage(cases, ["a", "b"])).toEqual([]);
  });
});

describe("exclusions, deletion and old-case separation", () => {
  it("applies exclusions by case id or source key and reports unmatched requests", () => {
    const cases = [
      makeCase({ id: "a", source: "reddit", threadId: "t-a" }),
      makeCase({ id: "b", source: "x", threadId: "t-b" }),
      makeCase({ id: "c", source: "reddit", threadId: "t-c" }),
    ];
    const result = applyExclusions(cases, [
      {
        caseId: "a",
        sourceKey: null,
        reason: "withdrawn",
        note: "Synthetic",
        recordedAt: T0,
      },
      {
        caseId: null,
        sourceKey: { source: "x", threadId: "t-b" },
        reason: "rights-revoked",
        note: "Synthetic",
        recordedAt: T0,
      },
      {
        caseId: "missing",
        sourceKey: null,
        reason: "other",
        note: "Synthetic",
        recordedAt: T0,
      },
    ]);
    expect(result.kept.map((c) => c.id)).toEqual(["c"]);
    expect(result.excluded.map((c) => c.id)).toEqual(["a", "b"]);
    expect(result.unmatched).toHaveLength(1);
  });

  it("deletes a case and its related duplicate/cross-post group, leaving content-free tombstones", () => {
    const cases = [
      makeCase({ id: "a", duplicateGroup: "dup-1", excerpts: [{ kind: "title", text: "SECRET-EXCERPT" }] }),
      makeCase({ id: "b", duplicateGroup: "dup-1" }),
      makeCase({ id: "c" }),
    ];
    const result = applyDeletions(cases, [
      {
        caseId: "a",
        sourceKey: null,
        requestedAt: T0,
        reason: "privacy-deletion",
        status: "completed",
      },
    ]);
    expect(result.remaining.map((c) => c.id)).toEqual(["c"]);
    expect(result.deletedIds).toEqual(["a", "b"]);
    expect(result.ledger).toHaveLength(1);
    expect(result.ledger[0].deletedIds).toEqual(["a", "b"]);
    expect(JSON.stringify(result.ledger)).not.toContain("SECRET-EXCERPT");
  });

  it("deletes by source key across comments on the same thread", () => {
    const cases = [
      makeCase({ id: "a", source: "reddit", threadId: "thread-1", parentId: "p1" }),
      makeCase({ id: "b", source: "reddit", threadId: "thread-1", parentId: "p2" }),
      makeCase({ id: "c", source: "reddit", threadId: "thread-2", parentId: "p3" }),
    ];
    const result = applyDeletions(cases, [
      {
        caseId: null,
        sourceKey: { source: "reddit", threadId: "thread-1" },
        requestedAt: T0,
        reason: "withdrawn",
        status: "completed",
      },
    ]);
    expect(result.remaining.map((c) => c.id)).toEqual(["c"]);
  });

  it("keeps 36 old cases separate and rejects overlap with fresh cases", () => {
    const fresh = [makeCase({ id: "fresh-1" })];
    const old = makeOldCases(36);
    expect(old).toHaveLength(36);
    const split = splitFreshAndOld(fresh, old);
    expect(split.fresh).toHaveLength(1);
    expect(split.oldCases).toHaveLength(36);
    expect(split.oldCases.every((c) => c.corpus === "old")).toBe(true);
    expect(() =>
      assertOldCasesSeparate(
        [makeCase({ id: old[0].id })],
        old,
      ),
    ).toThrow(/old/i);
  });
});
