import { describe, expect, it } from "vitest";
import {
  SPOT_CHECK_TARGET,
  buildDisagreementReport,
  buildReviewArtifacts,
  findReviewerLeakage,
  parseSpotCheckReview,
  validateBlankReviewPack,
} from "@/lib/eval/benchmark-review";
import {
  T0,
  T1,
  T2,
  makeAgentJudgment,
  makeSpotCandidate,
} from "./helpers/eval-fixtures";

function tenCandidates() {
  return Array.from({ length: 10 }, (_, i) =>
    makeSpotCandidate({
      id: `cand-${String(i + 1).padStart(3, "0")}`,
    }),
  );
}

function tenJudgments() {
  return Array.from({ length: 10 }, (_, i) =>
    makeAgentJudgment({
      candidateId: `cand-${String(i + 1).padStart(3, "0")}`,
      reason: `AGENT-ONLY-REASON-${i + 1}`,
      best: `agent-best-${i + 1}`,
      worst: `agent-worst-${i + 1}`,
      tieOrAlternate:
        i === 0
          ? { kind: "tie", ref: "agent-tie-ref", reason: "agent tie reason" }
          : { kind: "none", ref: null, reason: null },
    }),
  );
}

describe("blank spot-check review pack", () => {
  it("builds exactly ten blank items with new IDs and no scores or model answers", () => {
    const candidates = tenCandidates();
    const judgments = tenJudgments();
    const artifacts = buildReviewArtifacts({
      candidates,
      agentJudgments: judgments,
    });

    expect(artifacts.pack.items).toHaveLength(SPOT_CHECK_TARGET);
    expect(artifacts.pack.items.map((i) => i.reviewId)).toEqual(
      Array.from({ length: 10 }, (_, i) => `spot-${String(i + 1).padStart(3, "0")}`),
    );
    const candidateIds = new Set(candidates.map((c) => c.id));
    for (const item of artifacts.pack.items) {
      expect(candidateIds.has(item.reviewId)).toBe(false);
      expect(item.review.decision).toBeNull();
      expect(item.review.decisionReason).toBe("");
      expect(item.review.best).toBeNull();
      expect(item.review.worst).toBeNull();
      expect(item.review.tieOrAlternate).toEqual({
        kind: null,
        ref: null,
        reason: null,
      });
    }
    expect(validateBlankReviewPack(artifacts.pack).valid).toBe(true);

    const serialized = JSON.stringify(artifacts.pack);
    expect(serialized).not.toContain("AGENT-ONLY-REASON");
    expect(serialized).not.toContain("agent-best-");
    expect(serialized).not.toContain("synthetic-agent-model");
    expect(serialized).not.toMatch(/"score[s]?"/i);
    expect(serialized).not.toMatch(/"modelAnswer/i);
  });

  it("preserves original agent judgments separately and does not mutate inputs", () => {
    const candidates = tenCandidates();
    const judgments = tenJudgments();
    const snapshot = JSON.stringify(judgments);

    const artifacts = buildReviewArtifacts({
      candidates,
      agentJudgments: judgments,
    });

    expect(artifacts.agentJudgmentsArchive.labelOrigin).toBe("agent");
    expect(artifacts.agentJudgmentsArchive.judgments).toEqual(judgments);
    expect(JSON.stringify(judgments)).toBe(snapshot);
    expect(JSON.stringify(artifacts.pack)).not.toContain("labelOrigin");
    // Agent archive is disjoint from the human review pack.
    expect(JSON.stringify(artifacts.pack)).not.toContain(
      artifacts.agentJudgmentsArchive.judgments[0].reason,
    );
    expect(artifacts.mapping).toHaveLength(10);
    expect(new Set(artifacts.mapping.map((m) => m.candidateId)).size).toBe(10);
  });

  it("rejects packs that leak scores, model answers, or agent labels", () => {
    const artifacts = buildReviewArtifacts({
      candidates: tenCandidates(),
      agentJudgments: tenJudgments(),
    });
    const tampered = structuredClone(artifacts.pack) as unknown as Record<
      string,
      unknown
    >;
    tampered.score = 0.9;
    expect(validateBlankReviewPack(tampered).valid).toBe(false);

    const tamperedItem = structuredClone(artifacts.pack);
    (tamperedItem.items[0] as unknown as Record<string, unknown>).modelAnswer = "42";
    expect(validateBlankReviewPack(tamperedItem).valid).toBe(false);

    const tamperedReview = structuredClone(artifacts.pack) as unknown as {
      items: Array<{ review: Record<string, unknown> }>;
    };
    tamperedReview.items[0].review.best = "pre-filled";
    expect(validateBlankReviewPack(tamperedReview).valid).toBe(false);
  });

  it("detects reviewer isolation leaks against original agent judgments", () => {
    const artifacts = buildReviewArtifacts({
      candidates: tenCandidates(),
      agentJudgments: tenJudgments(),
    });
    expect(findReviewerLeakage(artifacts.pack, tenJudgments())).toEqual([]);

    const leaked = structuredClone(artifacts.pack);
    (leaked.items[0] as unknown as Record<string, unknown>).hint =
      "AGENT-ONLY-REASON-1 synthetic-agent-model";
    const leaks = findReviewerLeakage(leaked, tenJudgments());
    expect(leaks.length).toBeGreaterThan(0);
  });
});

describe("spot-check review records and adjudication", () => {
  function review(reviewId: string, overrides: Record<string, unknown> = {}) {
    return {
      reviewId,
      reviewerId: "synthetic-reviewer-1",
      reviewedAt: T2,
      blinded: true,
      decision: "surface",
      decisionReason: "Synthetic human reason",
      best: "human-best",
      worst: "human-worst",
      tieOrAlternate: { kind: "none", ref: null, reason: null },
      ...overrides,
    };
  }

  it("requires surface/skip + reason, best/worst, tie/alternate and reason rules", () => {
    expect(parseSpotCheckReview(review("spot-001")).decision).toBe("surface");

    expect(parseSpotCheckReview(review("spot-001", { decision: "skip" })).decision).toBe(
      "skip",
    );

    expect(parseSpotCheckReview(review("spot-001", { best: null, worst: null }))).toBeTruthy();

    expect(() =>
      parseSpotCheckReview(review("spot-001", { decisionReason: "" })),
    ).toThrow();
    expect(() =>
      parseSpotCheckReview(
        review("spot-001", {
          tieOrAlternate: { kind: "tie", ref: null, reason: null },
        }),
      ),
    ).toThrow();
    expect(() =>
      parseSpotCheckReview(
        review("spot-001", {
          tieOrAlternate: { kind: "alternate", ref: "alt-1", reason: "More current" },
        }),
      ),
    ).not.toThrow();
    expect(() =>
      parseSpotCheckReview(review("spot-001", { blinded: false as never })),
    ).toThrow();
  });

  it("reports disagreements against preserved agent judgments, with adjudication", () => {
    const artifacts = buildReviewArtifacts({
      candidates: tenCandidates(),
      agentJudgments: tenJudgments(),
    });
    const reviews = artifacts.pack.items.map((item, i) => {
      if (i === 0) {
        // Disagrees on decision + best/worst + tie.
        return review(item.reviewId, {
          decision: "skip",
          decisionReason: "Human says low signal",
          best: "human-best-1",
          worst: "human-worst-1",
          tieOrAlternate: { kind: "none", ref: null, reason: null },
        });
      }
      if (i === 1) {
        return review(item.reviewId, {
          best: "different-best-2",
          worst: "agent-worst-2",
          decisionReason: "Synthetic human reason",
        });
      }
      return review(item.reviewId, {
        best: `agent-best-${i + 1}`,
        worst: `agent-worst-${i + 1}`,
      });
    });

    const adjudications = [
      {
        reviewId: "spot-001",
        adjudicatedBy: "synthetic-adjudicator",
        adjudicatedAt: T2,
        resolution: "human" as const,
        finalDecision: "skip" as const,
        finalReason: "Confirmed low signal",
      },
    ];

    const report = buildDisagreementReport({
      pack: artifacts.pack,
      mapping: artifacts.mapping,
      reviews,
      agentJudgments: tenJudgments(),
      adjudications,
    });

    expect(report.totalReviewed).toBe(10);
    expect(report.agreements).toBe(8);
    expect(report.disagreements).toHaveLength(2);
    const first = report.disagreements.find((d) => d.reviewId === "spot-001");
    expect(first?.fields).toEqual(
      expect.arrayContaining(["decision", "best", "worst", "tieOrAlternate"]),
    );
    expect(first?.adjudication?.finalDecision).toBe("skip");
    expect(first?.adjudication?.resolution).toBe("human");
    const second = report.disagreements.find((d) => d.reviewId === "spot-002");
    expect(second?.fields).toEqual(expect.arrayContaining(["best"]));
    expect(second?.adjudication).toBeNull();
    expect(report.unadjudicatedCount).toBe(1);
    expect(report.agentJudgmentsArchive.judgments).toEqual(tenJudgments());
  });

  it("reports missing reviews rather than inventing them", () => {
    const artifacts = buildReviewArtifacts({
      candidates: tenCandidates(),
      agentJudgments: tenJudgments(),
    });
    const partial = artifacts.pack.items.slice(0, 4).map((item) => {
      const n = Number(item.reviewId.split("-")[1]);
      return review(item.reviewId, {
        best: `agent-best-${n}`,
        worst: `agent-worst-${n}`,
      });
    });
    const report = buildDisagreementReport({
      pack: artifacts.pack,
      mapping: artifacts.mapping,
      reviews: partial,
      agentJudgments: tenJudgments(),
      adjudications: [],
    });
    expect(report.totalReviewed).toBe(4);
    expect(report.missingReviewIds).toHaveLength(6);
    expect(report.totalReviewed + report.missingReviewIds.length).toBe(10);
  });

  it("does not let an unknown review id or unblinded review enter the report", () => {
    const artifacts = buildReviewArtifacts({
      candidates: tenCandidates(),
      agentJudgments: tenJudgments(),
    });
    const reviews = artifacts.pack.items.slice(0, 9).map((item) => {
      const n = Number(item.reviewId.split("-")[1]);
      return review(item.reviewId, {
        best: `agent-best-${n}`,
        worst: `agent-worst-${n}`,
      });
    });
    reviews.push(review("spot-999", {}));
    expect(() =>
      buildDisagreementReport({
        pack: artifacts.pack,
        mapping: artifacts.mapping,
        reviews,
        agentJudgments: tenJudgments(),
        adjudications: [],
      }),
    ).toThrow();

    const unblinded = [
      ...artifacts.pack.items.slice(0, 4).map((item) => {
        const n = Number(item.reviewId.split("-")[1]);
        return review(item.reviewId, {
          best: `agent-best-${n}`,
          worst: `agent-worst-${n}`,
        });
      }),
      review("spot-005", { blinded: false }),
    ];
    expect(() =>
      buildDisagreementReport({
        pack: artifacts.pack,
        mapping: artifacts.mapping,
        reviews: unblinded,
        agentJudgments: tenJudgments(),
        adjudications: [],
      }),
    ).toThrow();
  });
});
