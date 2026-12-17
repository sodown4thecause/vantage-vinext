import { describe, expect, it } from "vitest";
import {
  CLAIRIC_FLASH_COMPARISON_THRESHOLDS,
  FUTURE_METERED_EVAL_REQUIREMENTS,
  shouldCompareClairicFlash,
  summarizeVerificationEval,
  type VerificationEvalRecord,
} from "@/lib/verification/eval-report";
import { extractWithClairic } from "@/lib/verification/clairic-extractor";
import {
  hashDraft,
  type ClaimVerdict,
  type EvidencePassage,
  type VerificationResult,
} from "@/lib/verification/claim-receipts";

const WS = "ws-a";
const NOW = new Date("2026-12-01T00:00:00Z");
const passage: EvidencePassage = {
  passageId: "p1",
  workspaceId: WS,
  text: "Acme CLI supports Windows 11.",
  canonicalUrl: "https://docs.acme.dev/cli/platforms",
  effectiveDate: "2026-11-01",
};

function result(
  draftText: string,
  claims: ClaimVerdict[],
  decision: VerificationResult["policy"]["decision"],
): VerificationResult {
  return {
    draftHash: hashDraft(draftText),
    claims,
    policy: {
      decision,
      blocked: decision !== "show_receipts",
      reasons: decision === "show_receipts" ? [] : ["fixture"],
    },
  };
}

function supportedClaim(receiptQuote = "Acme CLI supports Windows 11"): ClaimVerdict {
  return {
    claimId: "c1",
    claimText: "Acme CLI supports Windows 11",
    kind: "product",
    verdict: "supported",
    receipt: { passageId: "p1", quote: receiptQuote, canonicalUrl: passage.canonicalUrl },
    reasons: [],
  };
}

describe("claim verification evaluation report", () => {
  it("aggregates extraction coverage, citation precision, false supports, missed contradictions and abstention by slice", async () => {
    const adapter = {
      extract: async () => ({
        items: [{ entity: "Acme CLI", version: "1.1", date: "2026-11-01", value: 30, unit: "seconds" }],
      }),
    };
    const extracted = await extractWithClairic({
      text: "Acme CLI v1.1 installs in 30 seconds on 2026-11-01.",
      passages: [passage],
      adapter,
    });
    const deterministic = {
      entity: "Acme CLI",
      version: "1.1",
      date: "2026-11-01",
      value: 30,
      unit: "s",
    };

    const records: VerificationEvalRecord[] = [
      {
        id: "supported",
        slice: "supported",
        result: result("Acme CLI supports Windows 11 [p1].", [supportedClaim()], "show_receipts"),
        passages: [passage],
        workspaceId: WS,
        draftText: "Acme CLI supports Windows 11 [p1].",
        deterministic,
        extracted: extracted.items[0],
        groundTruth: { supportable: { c1: true }, shouldAbstain: false },
      },
      {
        id: "false-support",
        slice: "community-anecdote",
        result: result("Acme CLI supports all setups [p1].", [supportedClaim()], "show_receipts"),
        passages: [passage],
        workspaceId: WS,
        draftText: "Acme CLI supports all setups [p1].",
        groundTruth: { supportable: { c1: false }, shouldAbstain: true },
      },
      {
        id: "missed-contradiction",
        slice: "negation",
        result: result(
          "Acme CLI supports Windows 11 [p1].",
          [
            {
              claimId: "c1",
              claimText: "Acme CLI supports Windows 11",
              kind: "product",
              verdict: "unverified",
              reasons: ["insufficient-evidence"],
            },
          ],
          "abstain",
        ),
        passages: [{ ...passage, text: "Acme CLI does not support Windows 11." }],
        workspaceId: WS,
        draftText: "Acme CLI supports Windows 11 [p1].",
        groundTruth: { contradicts: { c1: true }, shouldAbstain: true },
      },
      {
        id: "stale",
        slice: "stale-evidence",
        result: result(
          "Acme CLI supports Windows 11 [p1].",
          [
            {
              claimId: "c1",
              claimText: "Acme CLI supports Windows 11",
              kind: "product",
              verdict: "unverified",
              reasons: ["stale-evidence"],
            },
          ],
          "abstain",
        ),
        passages: [passage],
        workspaceId: WS,
        draftText: "Acme CLI supports Windows 11 [p1].",
        groundTruth: { shouldAbstain: true },
      },
      {
        id: "malformed-quote",
        slice: "fabricated-quote",
        result: result(
          "Acme CLI supports Windows 11 [p1].",
          [
            {
              ...supportedClaim("Acme CLI supports every OS"),
            },
          ],
          "show_receipts",
        ),
        passages: [passage],
        workspaceId: WS,
        draftText: "Acme CLI supports Windows 11 [p1].",
        groundTruth: { supportable: { c1: false }, shouldAbstain: true },
      },
    ];

    // Fix the malformed-quote fixture to be a genuine precision failure.
    records[1].result = result(
      "Acme CLI supports all setups [p1].",
      [
        {
          ...supportedClaim("Acme CLI supports Windows 11"),
          claimText: "Acme CLI supports all setups",
        },
      ],
      "show_receipts",
    );

    const report = summarizeVerificationEval(records, { now: NOW });
    expect(report.totalRecords).toBe(5);
    expect(report.extractionSamples).toBe(1);
    expect(report.extractionCoverage).toBe(1);
    expect(report.receiptsTotal).toBe(3);
    expect(report.receiptsValid).toBe(2);
    expect(report.citationPrecision).toBeCloseTo(2 / 3);
    expect(report.unsupportedMarkedSupported).toBe(2);
    expect(report.missedContradictions).toBe(1);
    expect(report.unexpectedNonAbstention).toBe(2);
    expect(report.abstentionBySlice["stale-evidence"]).toEqual({
      total: 1,
      abstained: 1,
      blocked: 1,
      rate: 1,
    });
    expect(report.abstentionBySlice["supported"]).toEqual({
      total: 1,
      abstained: 0,
      blocked: 0,
      rate: 0,
    });
    expect(report.abstentionBySlice["negation"].rate).toBe(1);
  });

  it("gates Clairic Flash comparison on clean extraction, citations and abstention", () => {
    const cleanRecords: VerificationEvalRecord[] = [
      {
        id: "ok",
        slice: "version",
        result: result("Acme CLI supports Windows 11 [p1].", [supportedClaim()], "show_receipts"),
        passages: [passage],
        workspaceId: WS,
        draftText: "Acme CLI supports Windows 11 [p1].",
        deterministic: { entity: "Acme CLI", version: "1.4" },
        extracted: { entity: "Acme CLI", version: "1.4" },
        groundTruth: { supportable: { c1: true }, shouldAbstain: false },
      },
    ];
    const clean = summarizeVerificationEval(cleanRecords);
    expect(clean.extractionCoverage).toBe(1);
    expect(clean.citationPrecision).toBe(1);
    expect(clean.unsupportedMarkedSupported).toBe(0);
    expect(clean.missedContradictions).toBe(0);
    expect(shouldCompareClairicFlash(clean)).toBe(true);

    const unclean = summarizeVerificationEval([
      ...cleanRecords,
      {
        id: "bad",
        slice: "generalisation",
        result: result("Acme CLI supports all setups [p1].", [supportedClaim()], "show_receipts"),
        passages: [passage],
        workspaceId: WS,
        draftText: "Acme CLI supports all setups [p1].",
        groundTruth: { supportable: { c1: false }, shouldAbstain: true },
      },
    ]);
    expect(shouldCompareClairicFlash(unclean)).toBe(false);
    expect(CLAIRIC_FLASH_COMPARISON_THRESHOLDS).toMatchObject({
      minExtractionCoverage: 0.9,
      minCitationPrecision: 1,
      maxUnsupportedMarkedSupported: 0,
      maxMissedContradictions: 0,
      maxUnexpectedNonAbstention: 0,
    });
    expect(FUTURE_METERED_EVAL_REQUIREMENTS).toEqual([
      "approved-cap",
      "ai-workers-gateway",
      "durable-spend-gate-per-pass",
    ]);
  });
});
