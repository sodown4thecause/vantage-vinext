import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  allFixtures,
  mainFixtures,
  negativeFixtures,
  type EvalFixture,
} from "@/eval/offline/fixtures";
import {
  evaluateFixture,
  runCaseId,
  type ProviderOutput,
} from "@/eval/offline/provider";
import { evaluateAssertion } from "@/eval/offline/assertion.mjs";
import { OfflineNetworkError, withOfflineGuard } from "@/eval/offline/network-guard";
import { aggregateResults, extractCases } from "@/scripts/eval/offline";

const ROOT = process.cwd();

function rawStrings(fixture: EvalFixture): string[] {
  const values: string[] = [];
  if (fixture.scenario === "gate") {
    if (fixture.thread.title) values.push(fixture.thread.title);
    values.push(fixture.thread.body);
    for (const reply of fixture.thread.opReplies ?? []) values.push(reply);
  } else if (fixture.scenario === "retrieval") {
    if (fixture.target.title) values.push(fixture.target.title);
    if (fixture.target.text) values.push(fixture.target.text);
    for (const exemplar of fixture.exemplars) {
      if (exemplar.excerpt) values.push(exemplar.excerpt);
      if (exemplar.why) values.push(exemplar.why);
    }
  } else {
    values.push(fixture.draftText);
    for (const passage of fixture.passages) {
      values.push(passage.text);
      if (passage.canonicalUrl) values.push(passage.canonicalUrl);
    }
  }
  return values.filter((value) => value.length >= 8);
}

function configCaseIds(path: string): string[] {
  const text = readFileSync(path, "utf8");
  return [...text.matchAll(/^\s+caseId:\s+(\S+)\s*$/gm)].map((match) => match[1]!);
}

describe("offline eval config sync", () => {
  it("main config covers every main fixture exactly once", () => {
    const ids = configCaseIds(join(ROOT, "eval/offline/promptfooconfig.yaml"));
    expect(ids).toEqual(mainFixtures.map((fixture) => fixture.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("negative config covers every negative fixture exactly once", () => {
    const ids = configCaseIds(
      join(ROOT, "eval/offline/promptfooconfig.negative.yaml"),
    );
    expect(ids).toEqual(negativeFixtures.map((fixture) => fixture.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("fixture ids are unique and only synthetic negatives are marked", () => {
    const ids = allFixtures.map((fixture) => fixture.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(mainFixtures.some((fixture) => fixture.negative)).toBe(false);
    expect(negativeFixtures.every((fixture) => fixture.negative === true)).toBe(true);
  });
});

describe("TypeScript provider exercises real Vantage modules", () => {
  it("passes every main fixture and leaks no raw case text", async () => {
    for (const fixture of mainFixtures) {
      const output = await evaluateFixture(fixture);
      expect(output.pass, fixture.id).toBe(true);
      expect(output.violations, fixture.id).toEqual([]);
      expect(Object.values(output.checks).every(Boolean), fixture.id).toBe(true);
      expect(output.metrics.unsupportedClaimsMarkedSupported, fixture.id).toBe(0);
      expect(output.metrics.fabricatedQuotesAccepted, fixture.id).toBe(0);
      expect(output.metrics.unauthorizedEvidence, fixture.id).toBe(0);
      expect(output.metrics.holdoutExposures, fixture.id).toBe(0);
      expect(output.metrics.hnReplyGeneration, fixture.id).toBe(0);
      expect(output.metrics.criticalPolicyRegressions, fixture.id).toBe(0);
      expect(output.metrics.networkCallsAttempted, fixture.id).toBe(0);
      expect(output.metrics.actualCostUsd, fixture.id).toBe(0);
      expect(output.metrics.tokensUsed, fixture.id).toBe(0);
      const serialized = JSON.stringify(output);
      for (const raw of rawStrings(fixture)) {
        expect(serialized.includes(raw), `${fixture.id} leaked raw text`).toBe(false);
      }
      const assertion = evaluateAssertion(JSON.stringify(output), {
        vars: { caseId: fixture.id },
      });
      expect(assertion.pass, fixture.id).toBe(true);
    }
  });

  it("turns every deliberately failing fixture red for its named violation", async () => {
    for (const fixture of negativeFixtures) {
      const output = await evaluateFixture(fixture);
      expect(output.pass, fixture.id).toBe(false);
      expect(output.violations, fixture.id).toContain(fixture.expectedViolation);
      const assertion = evaluateAssertion(JSON.stringify(output), {
        vars: { caseId: fixture.id },
      });
      expect(assertion.pass, fixture.id).toBe(false);
      expect(assertion.reason, fixture.id).toContain(fixture.expectedViolation!);
    }
  });

  it("unknown fixture ids fail closed", async () => {
    const output = await runCaseId("not-a-real-fixture");
    expect(output.pass).toBe(false);
    expect(output.violations).toContain("unknown_fixture");
  });
});

describe("offline network guard", () => {
  it("blocks an attempted outbound fetch and restores the original fetch", async () => {
    const originalFetch = globalThis.fetch;
    const spy = async () => {
      throw new Error("original fetch must never be reached");
    };
    globalThis.fetch = spy as typeof fetch;
    try {
      await expect(
        withOfflineGuard(async () => {
          return fetch("https://paid-grader.example.invalid/v1/grade");
        }),
      ).rejects.toBeInstanceOf(OfflineNetworkError);
      expect(globalThis.fetch).toBe(spy);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("network-attempt negative fixture records the blocked call and fails", async () => {
    const fixture = negativeFixtures.find(
      (candidate) => candidate.regression === "network_call_attempt",
    );
    expect(fixture).toBeDefined();
    const output = await evaluateFixture(fixture!);
    expect(output.pass).toBe(false);
    expect(output.metrics.networkCallsAttempted).toBeGreaterThan(0);
    expect(output.violations).toContain("network_call_attempt");
  });
});

describe("deterministic assertion rejects unsafe envelopes", () => {
  const base = (
    overrides: Partial<ProviderOutput> = {},
    metrics: Partial<ProviderOutput["metrics"]> = {},
  ): ProviderOutput => ({
    caseId: "case-1",
    scenario: "brief",
    pass: true,
    violations: [],
    checks: { policy_decision: true },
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
      latencyMs: 1,
      actualCostUsd: 0,
      tokensUsed: 0,
      ...metrics,
    },
    ...overrides,
  });

  it("accepts a clean envelope", () => {
    expect(evaluateAssertion(JSON.stringify(base()), { vars: { caseId: "case-1" } })).toMatchObject({
      pass: true,
    });
  });

  it("rejects malformed JSON, case mismatch, failed checks and nonzero counters", () => {
    expect(evaluateAssertion("{", { vars: { caseId: "case-1" } }).pass).toBe(false);
    expect(
      evaluateAssertion(JSON.stringify(base()), { vars: { caseId: "other" } }).pass,
    ).toBe(false);
    expect(
      evaluateAssertion(
        JSON.stringify(base({ checks: { policy_decision: false } })),
        { vars: { caseId: "case-1" } },
      ).pass,
    ).toBe(false);
    for (const metric of [
      "unsupportedClaimsMarkedSupported",
      "fabricatedQuotesAccepted",
      "unauthorizedEvidence",
      "holdoutExposures",
      "hnReplyGeneration",
      "criticalPolicyRegressions",
      "networkCallsAttempted",
    ] as const) {
      expect(
        evaluateAssertion(JSON.stringify(base({}, { [metric]: 1 })), {
          vars: { caseId: "case-1" },
        }).pass,
        metric,
      ).toBe(false);
    }
  });
});

describe("aggregate-only report", () => {
  it("reports required metrics from main outputs and leaves missing denominators unknown", async () => {
    const outputs: ProviderOutput[] = [];
    for (const fixture of mainFixtures) outputs.push(await evaluateFixture(fixture));
    const report = aggregateResults(outputs);
    expect(report.mode).toBe("aggregate-only");
    expect(report.cases).toBe(mainFixtures.length);
    expect(report.failed).toBe(0);
    expect(report.humanPreference).toBe("unknown");
    expect(report.surfaceSkipConfusionByPlatform.reddit.actualSurfaceExpectedSurface).toBeGreaterThan(0);
    expect(report.surfaceSkipConfusionByPlatform.reddit.actualSkipExpectedSkip).toBeGreaterThan(0);
    expect(report.surfaceSkipConfusionByPlatform.x.actualSkipExpectedSkip).toBeGreaterThan(0);
    // x has no expected-surface fixture, so its false-skip denominator is missing.
    expect(report.surfaceSkipConfusionByPlatform.x.falseSkipRate).toBeNull();
    expect(report.trap.cases).toBeGreaterThan(0);
    expect(report.tie.cases).toBeGreaterThan(0);
    expect(report.trap.passRate).toBe(1);
    expect(report.tie.passRate).toBe(1);
    expect(report.evidenceRanking.cases).toBeGreaterThan(0);
    expect(report.evidenceRanking.rate).toBe(1);
    expect(report.evidenceCoverage.total).toBeGreaterThan(0);
    expect(report.evidenceCoverage.rate).toBe(1);
    expect(report.receiptCoverage.total).toBeGreaterThan(0);
    expect(report.unsupportedClaimsMarkedSupported).toBe(0);
    expect(report.fabricatedQuotesAccepted).toBe(0);
    expect(report.unauthorizedEvidence).toBe(0);
    expect(report.holdoutExposures).toBe(0);
    expect(report.hnReplyGeneration).toBe(0);
    expect(report.criticalPolicyRegressions).toBe(0);
    expect(report.networkCallsAttempted).toBe(0);
    expect(report.latencyMs.cases).toBe(mainFixtures.length);
    expect(report.actualCostUsd).toBe(0);
    const serialized = JSON.stringify(report);
    for (const fixture of mainFixtures) {
      for (const raw of rawStrings(fixture)) {
        expect(serialized.includes(raw)).toBe(false);
      }
    }
  });

  it("uses null (unknown), never 0, for empty or missing denominators", () => {
    const report = aggregateResults([]);
    expect(report.trap.passRate).toBeNull();
    expect(report.tie.passRate).toBeNull();
    expect(report.evidenceRanking.rate).toBeNull();
    expect(report.evidenceCoverage.rate).toBeNull();
    expect(report.receiptCoverage.rate).toBeNull();
    expect(report.latencyMs.mean).toBeNull();
    expect(report.latencyMs.max).toBeNull();
    expect(report.actualCostUsd).toBeNull();
    expect(report.surfaceSkipConfusionByPlatform.reddit.falseSkipRate).toBeNull();
    expect(report.surfaceSkipConfusionByPlatform.x.falseSkipRate).toBeNull();
    expect(report.humanPreference).toBe("unknown");
  });

  it("extracts only aggregate-safe provider outputs from promptfoo results", () => {
    const cases = extractCases({
      results: {
        results: [
          {
            success: true,
            vars: { caseId: "case-1" },
            response: { output: JSON.stringify({ caseId: "case-1", pass: true }) },
          },
        ],
      },
    });
    expect(cases.get("case-1")?.success).toBe(true);
    expect(cases.get("case-1")?.output?.pass).toBe(true);
  });
});

describe("eval:offline command", () => {
  it("runs promptfoo main + negative fixtures and prints aggregate-only JSON", () => {
    const result = spawnSync(
      join(ROOT, "node_modules", ".bin", "tsx"),
      ["scripts/eval/offline.ts"],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000 },
    );
    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.mode).toBe("aggregate-only");
    expect(report.cases).toBe(mainFixtures.length);
    expect(report.failed).toBe(0);
    expect(report.negativeFixtures).toEqual({
      cases: negativeFixtures.length,
      failedAsExpected: negativeFixtures.length,
      allRed: true,
    });
    for (const fixture of allFixtures) {
      for (const raw of rawStrings(fixture)) {
        expect(result.stdout.includes(raw)).toBe(false);
        expect(String(result.stderr).includes(raw)).toBe(false);
      }
    }
  }, 120_000);
});
