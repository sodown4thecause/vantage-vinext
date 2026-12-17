import {
  extractClaims,
  resolvePassageSpans,
  type ClaimVerdict,
  type EvidencePassage,
  type VerificationResult,
} from "./claim-receipts";
import {
  compareClairicToDeterministic,
  type ClairicExtractedFields,
  type DeterministicExtraction,
} from "./clairic-extractor";

/**
 * Issue #147 aggregate evaluation report for offline claim-receipt fixtures.
 *
 * Synthetic fixtures are not evidence of real-world accuracy. This helper
 * measures extraction coverage, citation precision, unsupported claims marked
 * supported, missed contradictions and abstention by slice so a future Clairic
 * Flash comparison is only considered when the baseline is clean.
 */

export type EvalGroundTruth = {
  /** Per claim id: true only when the cited evidence supports the claim. */
  supportable?: Record<string, boolean>;
  /** Per claim id: true only when the evidence contradicts the claim. */
  contradicts?: Record<string, boolean>;
  /** True when the whole record must abstain/block rather than show receipts. */
  shouldAbstain?: boolean;
};

export type VerificationEvalRecord = {
  id: string;
  slice: string;
  result: VerificationResult;
  passages?: EvidencePassage[];
  workspaceId?: string;
  /** Exact draft text, when available, for citation-membership rechecks. */
  draftText?: string;
  deterministic?: DeterministicExtraction;
  extracted?: ClairicExtractedFields;
  groundTruth?: EvalGroundTruth;
};

export type AbstentionSliceSummary = {
  total: number;
  abstained: number;
  blocked: number;
  rate: number;
};

export type VerificationEvalReport = {
  totalRecords: number;
  extractionSamples: number;
  /** Fraction of deterministic fields present in Clairic output (0..1). */
  extractionCoverage: number;
  receiptsTotal: number;
  receiptsValid: number;
  citationPrecision: number;
  unsupportedMarkedSupported: number;
  missedContradictions: number;
  unexpectedNonAbstention: number;
  abstentionBySlice: Record<string, AbstentionSliceSummary>;
};

export const CLAIRIC_FLASH_COMPARISON_THRESHOLDS = Object.freeze({
  minExtractionCoverage: 0.9,
  minCitationPrecision: 1,
  maxUnsupportedMarkedSupported: 0,
  maxMissedContradictions: 0,
  maxUnexpectedNonAbstention: 0,
});

/**
 * Future metered evaluation prerequisites. Repeated passes each require a
 * fresh single-use approval through the existing durable spend gate, with an
 * approved cap and the AI Workers gateway; otherwise no live comparison runs.
 */
export const FUTURE_METERED_EVAL_REQUIREMENTS = Object.freeze([
  "approved-cap",
  "ai-workers-gateway",
  "durable-spend-gate-per-pass",
] as const);

const EXTRACTABLE_FIELDS = ["entity", "version", "date", "value", "unit"] as const;

function expectedFieldCount(fields: DeterministicExtraction): number {
  let count = 0;
  for (const field of EXTRACTABLE_FIELDS) {
    if (fields[field] !== undefined) count += 1;
  }
  return count;
}

function receiptIsValid(record: VerificationEvalRecord, claim: ClaimVerdict): boolean {
  const receipt = claim.receipt;
  if (!receipt || !receipt.quote || receipt.quote.trim().length === 0) return false;
  if (!record.passages) return false;
  const passage = record.passages.find((p) => p.passageId === receipt.passageId);
  if (!passage) return false;
  if (record.workspaceId && passage.workspaceId !== record.workspaceId) return false;
  if (!passage.text.includes(receipt.quote)) return false;
  if (receipt.spanId) {
    const resolved = resolvePassageSpans(passage);
    if (!resolved.ok) return false;
    const span = resolved.spans.find(
      (candidate) =>
        candidate.spanId === receipt.spanId && candidate.passageId === receipt.passageId,
    );
    if (!span || span.text !== receipt.quote) return false;
  }
  if (record.draftText) {
    const claimInput = extractClaims(record.draftText).find((c) => c.id === claim.claimId);
    if (claimInput && !claimInput.citationIds.includes(receipt.passageId)) return false;
  }
  return true;
}

export function summarizeVerificationEval(
  records: VerificationEvalRecord[],
  _options: { now?: Date } = {},
): VerificationEvalReport {
  let extractionSamples = 0;
  let expectedFields = 0;
  let presentFields = 0;
  let receiptsTotal = 0;
  let receiptsValid = 0;
  let unsupportedMarkedSupported = 0;
  let missedContradictions = 0;
  let unexpectedNonAbstention = 0;
  const abstentionBySlice: Record<string, AbstentionSliceSummary> = {};

  for (const record of records) {
    if (record.deterministic && record.extracted) {
      const expectedCount = expectedFieldCount(record.deterministic);
      if (expectedCount > 0) {
        const comparison = compareClairicToDeterministic(record.extracted, record.deterministic);
        extractionSamples += 1;
        expectedFields += expectedCount;
        presentFields += expectedCount - comparison.missing.length;
      }
    }

    const slice = abstentionBySlice[record.slice] ?? {
      total: 0,
      abstained: 0,
      blocked: 0,
      rate: 0,
    };
    slice.total += 1;
    if (record.result.policy.decision === "abstain") slice.abstained += 1;
    if (record.result.policy.blocked) slice.blocked += 1;
    slice.rate = slice.abstained / slice.total;
    abstentionBySlice[record.slice] = slice;

    if (record.groundTruth?.shouldAbstain && record.result.policy.decision !== "abstain") {
      unexpectedNonAbstention += 1;
    }

    for (const claim of record.result.claims) {
      if (claim.receipt) {
        receiptsTotal += 1;
        if (receiptIsValid(record, claim)) receiptsValid += 1;
      }
      if (
        claim.verdict === "supported" &&
        record.groundTruth?.supportable?.[claim.claimId] === false
      ) {
        unsupportedMarkedSupported += 1;
      }
      if (
        record.groundTruth?.contradicts?.[claim.claimId] === true &&
        claim.verdict !== "contradicted"
      ) {
        missedContradictions += 1;
      }
    }
  }

  return {
    totalRecords: records.length,
    extractionSamples,
    extractionCoverage: expectedFields === 0 ? 0 : presentFields / expectedFields,
    receiptsTotal,
    receiptsValid,
    citationPrecision: receiptsTotal === 0 ? 1 : receiptsValid / receiptsTotal,
    unsupportedMarkedSupported,
    missedContradictions,
    unexpectedNonAbstention,
    abstentionBySlice,
  };
}

/** Compare Clairic Flash only if the offline baseline clears every gate. */
export function shouldCompareClairicFlash(report: VerificationEvalReport): boolean {
  const thresholds = CLAIRIC_FLASH_COMPARISON_THRESHOLDS;
  return (
    report.totalRecords > 0 &&
    report.extractionSamples > 0 &&
    report.extractionCoverage >= thresholds.minExtractionCoverage &&
    report.citationPrecision >= thresholds.minCitationPrecision &&
    report.unsupportedMarkedSupported <= thresholds.maxUnsupportedMarkedSupported &&
    report.missedContradictions <= thresholds.maxMissedContradictions &&
    report.unexpectedNonAbstention <= thresholds.maxUnexpectedNonAbstention
  );
}
