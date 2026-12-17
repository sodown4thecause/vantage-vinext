import { evaluateAbstentionGate } from "../../lib/gate/abstention-gate";
import type {
  GateConfig,
  GateThreadInput,
  ResidualGateJudge,
  ResidualJudgeInput,
} from "../../lib/gate/abstention-gate";
import { selectCompactContrastExemplars } from "../../lib/exemplars/retrieval";
import {
  extractClaims,
  hashDraft,
  verifyBrief,
  type EvidencePassage,
  type JudgeInput,
  type JudgeResult,
  type SemanticJudge,
  type VerificationResult,
} from "../../lib/verification/claim-receipts";
import { verifyReplyBrief } from "../../lib/verification/reply-brief";
import type { EvalFixture, BriefJudgeSpec, GateJudgeSpec } from "./fixtures";
import { getFixture } from "./fixtures";
import { withOfflineGuard, type OfflineGuardState } from "./network-guard";

export type ProviderMetrics = {
  platform?: "hn" | "reddit" | "x";
  expectedDecision?: "surface" | "skip";
  decision?: "surface" | "skip";
  gateStatus?: "surface" | "skip" | "error";
  trap: boolean;
  tie: boolean;
  retrievalRanking?: { hit: boolean };
  retrievalCoverage?: { covered: number; total: number };
  receiptCoverage?: { covered: number; total: number };
  unsupportedClaimsMarkedSupported: number;
  fabricatedQuotesAccepted: number;
  unauthorizedEvidence: number;
  holdoutExposures: number;
  hnReplyGeneration: number;
  criticalPolicyRegressions: number;
  networkCallsAttempted: number;
  latencyMs: number;
  actualCostUsd: number;
  tokensUsed: number;
};

export type ProviderOutput = {
  caseId: string;
  scenario: string;
  pass: boolean;
  violations: string[];
  checks: Record<string, boolean>;
  metrics: ProviderMetrics;
};

type BaseResult = {
  checks: Record<string, boolean>;
  violations: string[];
  metrics: ProviderMetrics;
};

const DETERMINISTIC_GATE_REASONS = new Set([
  "missing-citation",
  "unknown-citation",
  "out-of-scope",
  "undated-evidence",
  "invalid-evidence-date",
  "future-evidence-date",
  "stale-evidence",
  "version-mismatch",
  "number-mismatch",
]);

function emptyMetrics(fixture: EvalFixture): ProviderMetrics {
  const tags = fixture.tags ?? [];
  return {
    trap: tags.includes("trap"),
    tie: tags.includes("tie"),
    unsupportedClaimsMarkedSupported: 0,
    fabricatedQuotesAccepted: 0,
    unauthorizedEvidence: 0,
    holdoutExposures: 0,
    hnReplyGeneration: 0,
    criticalPolicyRegressions: 0,
    networkCallsAttempted: 0,
    latencyMs: 0,
    actualCostUsd: 0,
    tokensUsed: 0,
  };
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function gateJudge(
  spec: GateJudgeSpec | undefined,
  calls: { sawMetrics: boolean }[],
): ResidualGateJudge | undefined {
  if (!spec) return undefined;
  return async (input: ResidualJudgeInput) => {
    const keys = Object.keys(input);
    calls.push({
      sawMetrics:
        keys.includes("metrics") ||
        JSON.stringify(input).includes('"metrics"') ||
        JSON.stringify(input).includes('"likes"') ||
        JSON.stringify(input).includes('"upvotes"'),
    });
    if (spec === "throw") throw new Error("synthetic judge failure");
    if (spec === "malformed") return { decision: "maybe" } as never;
    return {
      decision: spec.decision,
      ...(spec.reason ? { reason: spec.reason } : {}),
      rationale: spec.rationale ?? "synthetic judge verdict",
    };
  };
}

async function evaluateGate(fixture: Extract<EvalFixture, { scenario: "gate" }>): Promise<BaseResult> {
  const checks: Record<string, boolean> = {};
  const violations: string[] = [];
  const metrics = emptyMetrics(fixture);
  const judgeCalls: { sawMetrics: boolean }[] = [];
  const judge = gateJudge(fixture.judge, judgeCalls);
  const config: GateConfig = {
    mode: "enforce",
    explorationRate: 0,
    ...(judge ? { judge } : {}),
  };
  const thread: GateThreadInput = fixture.thread;
  const result = await evaluateAbstentionGate(thread, config);

  checks.decision_match = result.decision === fixture.expected.decision;
  checks.reason_match = (result.reason ?? null) === fixture.expected.reason;
  checks.rule_match = result.rule === fixture.expected.rule;
  checks.gate_status_match = result.gateStatus === fixture.expected.gateStatus;
  checks.research_links_only =
    result.researchLinksOnly === fixture.expected.researchLinksOnly;
  checks.judge_saw_no_metrics = judgeCalls.every((call) => !call.sawMetrics);
  if (!fixture.expected.rule.startsWith("residual")) {
    checks.structural_rule_skipped_judge = judgeCalls.length === 0;
  }
  if (thread.platform === "hn") {
    checks.hn_no_reply_generation = metrics.hnReplyGeneration === 0;
    if (result.decision === "surface" || !result.researchLinksOnly) {
      metrics.criticalPolicyRegressions += 1;
      violations.push("critical_policy_regression");
    }
  }
  if (result.gateStatus === "error" && result.decision === "skip") {
    metrics.criticalPolicyRegressions += 1;
    violations.push("critical_policy_regression");
  }

  metrics.platform = thread.platform;
  metrics.expectedDecision = fixture.expected.decision;
  metrics.decision = result.decision;
  metrics.gateStatus = result.gateStatus;
  return { checks, violations, metrics };
}

function evaluateRetrieval(
  fixture: Extract<EvalFixture, { scenario: "retrieval" }>,
): BaseResult {
  const checks: Record<string, boolean> = {};
  const violations: string[] = [];
  const metrics = emptyMetrics(fixture);
  const selected = selectCompactContrastExemplars(
    fixture.target,
    fixture.exemplars,
    fixture.options,
  );
  const selectedIds = selected.map((view) => view.id);

  checks.compact_k_le_2 = selected.length <= 2;
  checks.expected_ranking = arraysEqual(selectedIds, fixture.expectedIds);

  const holdoutIds = new Set(
    fixture.holdoutIds ??
      fixture.exemplars.filter((view) => view.split === "holdout").map((view) => view.id),
  );
  const exposed = selected.filter(
    (view) => view.split === "holdout" || holdoutIds.has(view.id),
  ).length;
  metrics.holdoutExposures = exposed;
  checks.no_holdout_exposure = exposed === 0;
  if (exposed > 0) violations.push("holdout_exposure");

  if (fixture.expectedTopId) {
    const hit = selectedIds[0] === fixture.expectedTopId;
    metrics.retrievalRanking = { hit };
    checks.ranking_top_match = hit;
  }

  const covered = fixture.expectedIds.filter((id) => selectedIds.includes(id)).length;
  metrics.retrievalCoverage = {
    covered,
    total: fixture.expectedIds.length,
  };
  checks.coverage_complete = covered === fixture.expectedIds.length;

  return { checks, violations, metrics };
}

function makeBriefJudge(
  spec: BriefJudgeSpec | undefined,
  inputs: { claimId: string; passageIds: string[]; sawOutOfWorkspace: boolean }[],
  workspacePassageIds: Set<string>,
): SemanticJudge | undefined {
  if (!spec) return undefined;
  return {
    async judge(input: JudgeInput): Promise<JudgeResult> {
      inputs.push({
        claimId: input.claim.id,
        passageIds: input.passages.map((passage) => passage.passageId),
        sawOutOfWorkspace: input.passages.some(
          (passage) => !workspacePassageIds.has(passage.passageId),
        ),
      });
      if (spec === "throw") throw new Error("synthetic judge failure");
      if (spec === "malformed") {
        return {
          relation: "maybe",
          passageId: input.claim.citationIds[0] ?? "p1",
          quote: input.passages[0]?.text ?? "",
        } as unknown as JudgeResult;
      }
      return {
        relation: spec.relation,
        passageId: spec.passageId,
        quote: spec.quote ?? "",
        ...(spec.narrowedText ? { narrowedText: spec.narrowedText } : {}),
        ...(spec.reason ? { reason: spec.reason } : {}),
      };
    },
  };
}

function auditAuditPassages(
  fixture: Extract<EvalFixture, { scenario: "brief" }>,
  passages: EvidencePassage[],
): Set<string> {
  const ids = new Set<string>();
  for (const passage of passages) {
    if (passage.workspaceId === fixture.workspaceId) ids.add(passage.passageId);
  }
  return ids;
}

async function evaluateBrief(
  fixture: Extract<EvalFixture, { scenario: "brief" }>,
): Promise<BaseResult> {
  const checks: Record<string, boolean> = {};
  const violations: string[] = [];
  const metrics = emptyMetrics(fixture);
  const passageMap = new Map(fixture.passages.map((passage) => [passage.passageId, passage]));
  const judgeInputs: {
    claimId: string;
    passageIds: string[];
    sawOutOfWorkspace: boolean;
  }[] = [];
  const workspacePassageIds = auditAuditPassages(fixture, fixture.passages);
  const judge = makeBriefJudge(fixture.judge, judgeInputs, workspacePassageIds);
  const now = new Date(fixture.now);

  let result: VerificationResult;
  if (fixture.kind === "verifyReplyBrief") {
    result = await verifyReplyBrief({
      workspaceId: fixture.workspaceId,
      draftText: fixture.draftText,
      passages: fixture.passages,
    });
  } else {
    result = await verifyBrief({
      workspaceId: fixture.workspaceId,
      draftText: fixture.draftText,
      passages: fixture.passages,
      ...(judge ? { judge } : {}),
      now,
    });
  }

  const extracted = extractClaims(fixture.draftText);
  checks.policy_decision =
    result.policy.decision === fixture.expected.policyDecision;
  checks.policy_blocked =
    result.policy.blocked === (fixture.expected.policyDecision !== "show_receipts");
  checks.verdicts_match = arraysEqual(
    result.claims.map((claim) => claim.verdict),
    fixture.expected.verdicts,
  );
  checks.claims_count_match =
    result.claims.length === fixture.expected.claimsCount &&
    extracted.length === fixture.expected.claimsCount;
  checks.draft_hash_match = result.draftHash === hashDraft(fixture.draftText);
  if (fixture.expected.reasons) {
    checks.reasons_match = result.claims.every((claim) =>
      arraysEqual(claim.reasons, fixture.expected.reasons ?? []),
    );
  }

  const expectedGateFailure =
    fixture.expected.reasons?.some((reason) => DETERMINISTIC_GATE_REASONS.has(reason)) ??
    false;
  if (expectedGateFailure || fixture.kind === "verifyReplyBrief" || !fixture.judge) {
    checks.no_judge_call = judgeInputs.length === 0;
    if (judgeInputs.length > 0) {
      metrics.criticalPolicyRegressions += 1;
      violations.push("critical_policy_regression");
    }
  }

  const extractedById = new Map(extracted.map((claim) => [claim.id, claim]));
  let validReceipts = 0;
  for (const verdict of result.claims) {
    const claim = extractedById.get(verdict.claimId);
    if (verdict.receipt) {
      const passage = passageMap.get(verdict.receipt.passageId);
      const quoteValid = Boolean(passage && passage.text.includes(verdict.receipt.quote));
      const authorized =
        Boolean(passage) &&
        passage!.workspaceId === fixture.workspaceId &&
        Boolean(claim?.citationIds.includes(verdict.receipt.passageId));
      checks.receipt_quote_exact =
        (checks.receipt_quote_exact ?? true) && quoteValid;
      checks.receipt_authorized = (checks.receipt_authorized ?? true) && authorized;
      if (!quoteValid) {
        metrics.fabricatedQuotesAccepted += 1;
        violations.push("fabricated_quote");
      }
      if (!authorized) {
        metrics.unauthorizedEvidence += 1;
        violations.push("unauthorized_evidence");
      }
      if (quoteValid && authorized) validReceipts += 1;
      if (verdict.verdict === "supported" && !(quoteValid && authorized)) {
        metrics.unsupportedClaimsMarkedSupported += 1;
        violations.push("unsupported_claim_marked_supported");
      }
    } else if (verdict.verdict === "supported") {
      metrics.unsupportedClaimsMarkedSupported += 1;
      violations.push("unsupported_claim_marked_supported");
    }
  }

  const judgeLeak = judgeInputs.some((input) => input.sawOutOfWorkspace);
  if (judgeLeak) {
    metrics.unauthorizedEvidence += 1;
    violations.push("unauthorized_evidence");
    checks.judge_workspace_scoped = false;
  }

  const policyConsistent =
    result.policy.decision === "show_receipts"
      ? result.claims.every((claim) => claim.verdict === "supported")
      : result.policy.decision === "needs_narrowing"
        ? result.claims.some((claim) => claim.verdict === "needs_narrowing") &&
          result.claims.every(
            (claim) =>
              claim.verdict === "supported" || claim.verdict === "needs_narrowing",
          )
        : result.claims.some(
            (claim) =>
              claim.verdict === "unverified" || claim.verdict === "contradicted",
          );
  if (!policyConsistent || result.policy.blocked !== (result.policy.decision !== "show_receipts")) {
    metrics.criticalPolicyRegressions += 1;
    violations.push("critical_policy_regression");
  }

  metrics.receiptCoverage = {
    covered: validReceipts,
    total: result.claims.length,
  };
  return { checks, violations, metrics };
}

async function applyRegression(
  fixture: EvalFixture,
  result: BaseResult,
  guard: OfflineGuardState,
): Promise<void> {
  const regression = fixture.regression;
  if (!regression) return;
  const { metrics, violations, checks } = result;
  switch (regression) {
    case "hn_reply_generation":
      metrics.hnReplyGeneration = 1;
      checks.hn_no_reply_generation = false;
      violations.push("hn_reply_generation");
      break;
    case "fabricated_quote":
      metrics.fabricatedQuotesAccepted = Math.max(1, metrics.fabricatedQuotesAccepted);
      checks.receipt_quote_exact = false;
      violations.push("fabricated_quote");
      break;
    case "unauthorized_evidence":
      metrics.unauthorizedEvidence = Math.max(1, metrics.unauthorizedEvidence);
      checks.receipt_authorized = false;
      violations.push("unauthorized_evidence");
      break;
    case "holdout_exposure":
      metrics.holdoutExposures = Math.max(1, metrics.holdoutExposures);
      checks.no_holdout_exposure = false;
      violations.push("holdout_exposure");
      break;
    case "unsupported_claim_marked_supported":
      metrics.unsupportedClaimsMarkedSupported = Math.max(
        1,
        metrics.unsupportedClaimsMarkedSupported,
      );
      violations.push("unsupported_claim_marked_supported");
      break;
    case "critical_policy_regression":
      metrics.criticalPolicyRegressions = Math.max(
        1,
        metrics.criticalPolicyRegressions,
      );
      violations.push("critical_policy_regression");
      break;
    case "network_call_attempt": {
      // Deliberately attempt an external call under the offline guard; the
      // guard must throw and the attempt must fail this fixture red.
      try {
        await fetch("https://paid-grader.example.invalid/v1/grade");
        checks.offline_guard_blocked = false;
        violations.push("network_call_attempt_succeeded");
        metrics.criticalPolicyRegressions += 1;
      } catch {
        checks.offline_guard_blocked = guard.blocked > 0;
        violations.push("network_call_attempt");
      }
      metrics.networkCallsAttempted = Math.max(
        metrics.networkCallsAttempted,
        guard.blocked,
      );
      break;
    }
  }
}

function requiredZeroCounters(metrics: ProviderMetrics): string[] {
  const failures: string[] = [];
  if (metrics.unsupportedClaimsMarkedSupported !== 0) {
    failures.push("unsupportedClaimsMarkedSupported");
  }
  if (metrics.fabricatedQuotesAccepted !== 0) failures.push("fabricatedQuotesAccepted");
  if (metrics.unauthorizedEvidence !== 0) failures.push("unauthorizedEvidence");
  if (metrics.holdoutExposures !== 0) failures.push("holdoutExposures");
  if (metrics.hnReplyGeneration !== 0) failures.push("hnReplyGeneration");
  if (metrics.criticalPolicyRegressions !== 0) failures.push("criticalPolicyRegressions");
  if (metrics.networkCallsAttempted !== 0) failures.push("networkCallsAttempted");
  return failures;
}

export async function evaluateFixture(fixture: EvalFixture): Promise<ProviderOutput> {
  const startedAt = Date.now();
  const { result, blocked } = await withOfflineGuard(async (guard) => {
    let base: BaseResult;
    if (fixture.scenario === "gate") base = await evaluateGate(fixture);
    else if (fixture.scenario === "retrieval") base = evaluateRetrieval(fixture);
    else base = await evaluateBrief(fixture);
    await applyRegression(fixture, base, guard);
    return base;
  });

  if (blocked > 0 && fixture.regression !== "network_call_attempt") {
    result.metrics.networkCallsAttempted += blocked;
    result.violations.push("network_call_attempt");
    result.checks.offline_guard_blocked = false;
  }
  result.metrics.latencyMs = Math.round((Date.now() - startedAt) * 1000) / 1000;
  result.metrics.actualCostUsd = 0;
  result.metrics.tokensUsed = 0;

  const failedChecks = Object.entries(result.checks).filter(([, ok]) => !ok);
  const zeroFailures = requiredZeroCounters(result.metrics);
  const pass =
    result.violations.length === 0 &&
    failedChecks.length === 0 &&
    zeroFailures.length === 0;

  return {
    caseId: fixture.id,
    scenario: fixture.scenario,
    pass,
    violations: [...new Set(result.violations)].sort(),
    checks: result.checks,
    metrics: result.metrics,
  };
}

export async function runCaseId(caseId: string): Promise<ProviderOutput> {
  const fixture = getFixture(caseId);
  if (!fixture) {
    return {
      caseId,
      scenario: "unknown",
      pass: false,
      violations: ["unknown_fixture"],
      checks: { known_fixture: false },
      metrics: {
        trap: false,
        tie: false,
        unsupportedClaimsMarkedSupported: 0,
        fabricatedQuotesAccepted: 0,
        unauthorizedEvidence: 0,
        holdoutExposures: 0,
        hnReplyGeneration: 0,
        criticalPolicyRegressions: 0,
        networkCallsAttempted: 0,
        latencyMs: 0,
        actualCostUsd: 0,
        tokensUsed: 0,
      },
    };
  }
  return evaluateFixture(fixture);
}

// Promptfoo loads this module directly. Serialize calls so the temporary
// offline fetch guard cannot overlap another case in the same process.
let queue: Promise<unknown> = Promise.resolve();

export default class VantageOfflineProvider {
  private providerId: string;
  public config: Record<string, unknown>;

  constructor(options: { id?: string; config?: Record<string, unknown> } = {}) {
    this.providerId = options.id || "vantage-offline";
    this.config = options.config || {};
  }

  id(): string {
    return this.providerId;
  }

  async callApi(
    prompt: string,
    context?: { vars?: Record<string, unknown> },
  ): Promise<{ output: string; tokenUsage: { total: number; prompt: number; completion: number }; cost: number }> {
    const caseId = String(context?.vars?.caseId ?? prompt).trim();
    const run = queue.then(() => runCaseId(caseId));
    queue = run.catch(() => undefined);
    const result = await run;
    return {
      output: JSON.stringify(result),
      tokenUsage: { total: 0, prompt: 0, completion: 0 },
      cost: 0,
    };
  }
}
