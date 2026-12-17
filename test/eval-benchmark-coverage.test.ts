import { describe, expect, it } from "vitest";
import {
  OLD_CASE_TARGET,
  TARGET_BY_SLICE,
  TARGET_BY_SOURCE_BUCKET,
  TARGET_TOTAL,
  buildCoverageReport,
} from "@/lib/eval/benchmark-coverage";
import {
  T2,
  makeCase,
  makeOldCase,
  makeOldCases,
  makeTargetCases,
} from "./helpers/eval-fixtures";

describe("benchmark target coverage", () => {
  it("pins the 200 fresh thread target, source buckets and overlapping slices", () => {
    expect(TARGET_TOTAL).toBe(200);
    expect(TARGET_BY_SOURCE_BUCKET).toEqual({
      x: 50,
      reddit: 60,
      "hacker-news": 30,
      devto: 25,
      stackoverflow: 20,
      "github-discussions-other": 15,
    });
    expect(TARGET_BY_SLICE).toEqual({
      "non-hn-skip": 60,
      trap: 40,
      "near-tie": 30,
      "obsolete-claim": 20,
      "disguised-promo": 20,
    });
    expect(OLD_CASE_TARGET).toBe(36);
  });

  it("reports zero actual coverage and the full documented shortfall when no data exists", () => {
    const report = buildCoverageReport({
      cases: [],
      oldCases: [],
      exclusions: [],
      deletions: [],
    });
    expect(report.total.actual).toBe(0);
    expect(report.total.target).toBe(200);
    expect(report.total.shortfall).toBe(200);
    expect(report.total.complete).toBe(false);
    for (const bucket of report.bySourceBucket) {
      expect(bucket.actual).toBe(0);
      expect(bucket.shortfall).toBe(bucket.target);
    }
    for (const slice of report.bySlice) {
      expect(slice.actual).toBe(0);
      expect(slice.shortfall).toBe(slice.target);
    }
    expect(report.oldCases.actual).toBe(0);
    expect(report.oldCases.shortfall).toBe(36);
    expect(report.shortfallReasons).toEqual([]);
  });

  it("reports full target coverage only when every bucket, slice and old-case target is met", () => {
    const report = buildCoverageReport({
      cases: makeTargetCases(),
      oldCases: makeOldCases(36),
      exclusions: [],
      deletions: [],
    });
    expect(report.total.actual).toBe(200);
    expect(report.total.shortfall).toBe(0);
    expect(report.total.complete).toBe(true);
    expect(report.oldCases.actual).toBe(36);
    expect(report.oldCases.shortfall).toBe(0);
    for (const bucket of report.bySourceBucket) {
      expect(bucket.shortfall, bucket.bucket).toBe(0);
    }
    for (const slice of report.bySlice) {
      expect(slice.shortfall, slice.slice).toBe(0);
    }
  });

  it("never invents rows for missing rights or labels and documents each shortfall reason", () => {
    const report = buildCoverageReport({
      cases: [
        makeCase({ id: "ok-1" }),
        makeCase({
          id: "no-rights",
          rights: { ...makeCase().rights, status: "unknown" },
        }),
        makeCase({
          id: "denied-rights",
          rights: { ...makeCase().rights, status: "denied" },
        }),
        makeCase({
          id: "no-label",
          labelProvenance: {
            kind: "unlabeled",
            reviewerId: null,
            model: null,
            reviewedAt: null,
            blinded: false,
          },
        }),
        makeCase({
          id: "agent-label",
          labelProvenance: {
            kind: "agent-label",
            reviewerId: null,
            model: "synthetic-agent-model",
            reviewedAt: T2,
            blinded: true,
          },
        }),
        makeCase({ id: "bad-source", source: "alexandria" }),
      ],
      oldCases: [],
      exclusions: [],
      deletions: [],
    });

    expect(report.total.actual).toBe(1);
    expect(report.total.shortfall).toBe(199);
    expect(report.total.complete).toBe(false);
    expect(report.disqualified).toHaveLength(5);
    expect(report.shortfallReasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: "missing-rights", count: 1 }),
        expect.objectContaining({ reason: "rights-denied", count: 1 }),
        expect.objectContaining({ reason: "missing-label", count: 1 }),
        expect.objectContaining({ reason: "non-human-label", count: 1 }),
        expect.objectContaining({ reason: "unapproved-source", count: 1 }),
      ]),
    );
  });

  it("counts exclusions and deletions out of actual coverage and keeps old cases separate", () => {
    const keep = makeCase({ id: "keep-1", source: "x", slices: ["trap"] });
    const excluded = makeCase({ id: "excluded-1", source: "x" });
    const deleted = makeCase({ id: "deleted-1", source: "x" });
    const old = makeOldCase({ id: "old-1", source: "x" });

    const report = buildCoverageReport({
      cases: [keep, excluded, deleted],
      oldCases: [old],
      exclusions: [
        {
          caseId: "excluded-1",
          sourceKey: null,
          reason: "withdrawn",
          note: "Synthetic withdrawal",
          recordedAt: T2,
        },
      ],
      deletions: [
        {
          caseId: "deleted-1",
          sourceKey: null,
          requestedAt: T2,
          reason: "source-removed",
          status: "completed",
        },
      ],
    });

    expect(report.total.actual).toBe(1);
    expect(report.excludedCount).toBe(1);
    expect(report.deletedCount).toBe(1);
    expect(report.bySourceBucket.find((b) => b.bucket === "x")?.actual).toBe(1);
    expect(report.oldCases.actual).toBe(1);
    expect(report.total.actual).toBe(1);
    expect(report.disqualified.map((d) => d.id)).toEqual(
      expect.arrayContaining(["excluded-1", "deleted-1"]),
    );
  });

  it("counts non-HN skips only for non-HN sources", () => {
    const report = buildCoverageReport({
      cases: [
        makeCase({ id: "skip-reddit", source: "reddit", slices: ["non-hn-skip"] }),
        makeCase({
          id: "skip-hn",
          source: "hacker-news",
          slices: ["non-hn-skip"],
          rights: {
            status: "permitted",
            basis: "research-only fixture",
            permittedExcerptKinds: ["title", "metadata"],
            maxExcerptChars: 200,
          },
          excerpts: [{ kind: "title", text: "Synthetic HN title" }],
        }),
      ],
      oldCases: [],
      exclusions: [],
      deletions: [],
    });
    expect(report.total.actual).toBe(2);
    expect(report.bySlice.find((s) => s.slice === "non-hn-skip")?.actual).toBe(1);
  });
});
