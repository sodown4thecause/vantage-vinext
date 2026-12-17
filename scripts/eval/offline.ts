#!/usr/bin/env tsx
/**
 * Offline Promptfoo regression runner (issue #145).
 *
 * - Runs the synthetic main config (all cases must pass) and the negative
 *   config (every deliberately failing fixture must go red for its named
 *   violation).
 * - Disables telemetry, update checks, sharing, remote generation and caches.
 * - Prints only an aggregate report; raw fixture text never enters promptfoo
 *   vars, provider output, logs or temp reports. Temp reports are deleted.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mainFixtures, negativeFixtures } from "../../eval/offline/fixtures";
import type { ProviderOutput } from "../../eval/offline/provider";

export type PlatformConfusion = {
  actualSurfaceExpectedSurface: number;
  actualSurfaceExpectedSkip: number;
  actualSkipExpectedSurface: number;
  actualSkipExpectedSkip: number;
  falseSkipRate: number | null;
};

export type AggregateReport = {
  mode: "aggregate-only";
  cases: number;
  passed: number;
  failed: number;
  surfaceSkipConfusionByPlatform: Record<"reddit" | "x", PlatformConfusion>;
  trap: { cases: number; passed: number; passRate: number | null };
  tie: { cases: number; passed: number; passRate: number | null };
  evidenceRanking: { hits: number; cases: number; rate: number | null };
  evidenceCoverage: { covered: number; total: number; rate: number | null };
  receiptCoverage: { covered: number; total: number; rate: number | null };
  unsupportedClaimsMarkedSupported: number;
  fabricatedQuotesAccepted: number;
  unauthorizedEvidence: number;
  holdoutExposures: number;
  hnReplyGeneration: number;
  criticalPolicyRegressions: number;
  networkCallsAttempted: number;
  latencyMs: { cases: number; total: number; mean: number | null; max: number | null };
  actualCostUsd: number | null;
  tokensUsed: number;
  humanPreference: "unknown";
  humanPreferenceNote: string;
  negativeFixtures: { cases: number; failedAsExpected: number; allRed: boolean };
};

function emptyConfusion(): PlatformConfusion {
  return {
    actualSurfaceExpectedSurface: 0,
    actualSurfaceExpectedSkip: 0,
    actualSkipExpectedSurface: 0,
    actualSkipExpectedSkip: 0,
    falseSkipRate: null,
  };
}

function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

/** Null means the denominator is missing, so the rate stays unknown. */
export function aggregateResults(outputs: ProviderOutput[]): AggregateReport {
  const confusion = {
    reddit: emptyConfusion(),
    x: emptyConfusion(),
  } as Record<"reddit" | "x", PlatformConfusion>;
  let trapCases = 0;
  let trapPassed = 0;
  let tieCases = 0;
  let tiePassed = 0;
  let rankingHits = 0;
  let rankingCases = 0;
  let coverageCovered = 0;
  let coverageTotal = 0;
  let receiptCovered = 0;
  let receiptTotal = 0;
  let latencyTotal = 0;
  let latencyMax = 0;
  let costTotal = 0;
  let tokensUsed = 0;

  for (const output of outputs) {
    const m = output.metrics;
    if (
      m.platform &&
      m.platform !== "hn" &&
      (m.platform === "reddit" || m.platform === "x") &&
      m.expectedDecision &&
      m.decision
    ) {
      const bucket = confusion[m.platform];
      if (m.decision === "surface" && m.expectedDecision === "surface") {
        bucket.actualSurfaceExpectedSurface += 1;
      } else if (m.decision === "surface" && m.expectedDecision === "skip") {
        bucket.actualSurfaceExpectedSkip += 1;
      } else if (m.decision === "skip" && m.expectedDecision === "surface") {
        bucket.actualSkipExpectedSurface += 1;
      } else {
        bucket.actualSkipExpectedSkip += 1;
      }
    }
    if (m.trap) {
      trapCases += 1;
      if (output.pass) trapPassed += 1;
    }
    if (m.tie) {
      tieCases += 1;
      if (output.pass) tiePassed += 1;
    }
    if (m.retrievalRanking) {
      rankingCases += 1;
      if (m.retrievalRanking.hit) rankingHits += 1;
    }
    if (m.retrievalCoverage) {
      coverageCovered += m.retrievalCoverage.covered;
      coverageTotal += m.retrievalCoverage.total;
    }
    if (m.receiptCoverage) {
      receiptCovered += m.receiptCoverage.covered;
      receiptTotal += m.receiptCoverage.total;
    }
    latencyTotal += m.latencyMs;
    latencyMax = Math.max(latencyMax, m.latencyMs);
    costTotal += m.actualCostUsd;
    tokensUsed += m.tokensUsed;
  }

  for (const bucket of Object.values(confusion)) {
    const expectedSurface =
      bucket.actualSurfaceExpectedSurface + bucket.actualSkipExpectedSurface;
    bucket.falseSkipRate =
      expectedSurface > 0 ? bucket.actualSkipExpectedSurface / expectedSurface : null;
  }

  const passed = outputs.filter((output) => output.pass).length;
  const cases = outputs.length;
  return {
    mode: "aggregate-only",
    cases,
    passed,
    failed: cases - passed,
    surfaceSkipConfusionByPlatform: confusion,
    trap: { cases: trapCases, passed: trapPassed, passRate: rate(trapPassed, trapCases) },
    tie: { cases: tieCases, passed: tiePassed, passRate: rate(tiePassed, tieCases) },
    evidenceRanking: {
      hits: rankingHits,
      cases: rankingCases,
      rate: rate(rankingHits, rankingCases),
    },
    evidenceCoverage: {
      covered: coverageCovered,
      total: coverageTotal,
      rate: rate(coverageCovered, coverageTotal),
    },
    receiptCoverage: {
      covered: receiptCovered,
      total: receiptTotal,
      rate: rate(receiptCovered, receiptTotal),
    },
    unsupportedClaimsMarkedSupported: outputs.reduce(
      (sum, output) => sum + output.metrics.unsupportedClaimsMarkedSupported,
      0,
    ),
    fabricatedQuotesAccepted: outputs.reduce(
      (sum, output) => sum + output.metrics.fabricatedQuotesAccepted,
      0,
    ),
    unauthorizedEvidence: outputs.reduce(
      (sum, output) => sum + output.metrics.unauthorizedEvidence,
      0,
    ),
    holdoutExposures: outputs.reduce(
      (sum, output) => sum + output.metrics.holdoutExposures,
      0,
    ),
    hnReplyGeneration: outputs.reduce(
      (sum, output) => sum + output.metrics.hnReplyGeneration,
      0,
    ),
    criticalPolicyRegressions: outputs.reduce(
      (sum, output) => sum + output.metrics.criticalPolicyRegressions,
      0,
    ),
    networkCallsAttempted: outputs.reduce(
      (sum, output) => sum + output.metrics.networkCallsAttempted,
      0,
    ),
    latencyMs: {
      cases,
      total: Math.round(latencyTotal * 1000) / 1000,
      mean: cases > 0 ? Math.round((latencyTotal / cases) * 1000) / 1000 : null,
      max: cases > 0 ? latencyMax : null,
    },
    actualCostUsd: cases > 0 ? costTotal : null,
    tokensUsed,
    humanPreference: "unknown",
    humanPreferenceNote:
      "not measured: synthetic fixtures have no human preference labels; weak labels are never substituted",
    negativeFixtures: { cases: negativeFixtures.length, failedAsExpected: 0, allRed: false },
  };
}

type PromptfooResult = {
  success?: boolean;
  vars?: Record<string, unknown>;
  response?: { output?: unknown; error?: string };
  gradingResult?: { reason?: string };
};

type ParsedCase = {
  caseId: string;
  success: boolean;
  output: ProviderOutput | null;
  gradingReason: string;
};

function parseOutput(raw: unknown): ProviderOutput | null {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as ProviderOutput;
  } catch {
    return null;
  }
}

export function extractCases(report: unknown): Map<string, ParsedCase> {
  const root = report as { results?: { results?: PromptfooResult[] } };
  const rows = root?.results?.results ?? [];
  const map = new Map<string, ParsedCase>();
  for (const row of rows) {
    const caseId = String(row.vars?.caseId ?? "");
    if (!caseId) continue;
    map.set(caseId, {
      caseId,
      success: row.success === true,
      output: parseOutput(row.response?.output),
      gradingReason: String(row.gradingResult?.reason ?? ""),
    });
  }
  return map;
}

const OFFLINE_ENV = {
  PROMPTFOO_DISABLE_TELEMETRY: "1",
  PROMPTFOO_DISABLE_UPDATE: "1",
  PROMPTFOO_DISABLE_REMOTE_GENERATION: "true",
  PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION: "true",
  PROMPTFOO_DISABLE_SHARING: "1",
  PROMPTFOO_SELF_HOSTED: "1",
  NO_COLOR: "1",
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function runPromptfooConfig(configPath: string): {
  status: number;
  cases: Map<string, ParsedCase>;
  stderr: string;
} {
  const tempDir = mkdtempSync(join(tmpdir(), "vantage-eval-"));
  const outputPath = join(tempDir, "results.json");
  try {
    const bin = join(ROOT, "node_modules", ".bin", "promptfoo");
    const result = spawnSync(
      bin,
      [
        "eval",
        "-c",
        configPath,
        "--no-cache",
        "--no-table",
        "--no-progress-bar",
        "--no-share",
        "--no-write",
        "-j",
        "1",
        "-o",
        outputPath,
      ],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          ...OFFLINE_ENV,
          // Promptfoo refuses the shared user DB under VITEST; keep the whole
          // run in memory/temp so no case text or cache escapes or persists.
          IS_TESTING: "true",
          PROMPTFOO_CONFIG_DIR: join(tempDir, "promptfoo-config"),
        },
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    const status = result.status ?? 1;
    const stderr = String(result.stderr ?? "").slice(0, 1200);
    if (!existsSync(outputPath)) {
      return { status, cases: new Map(), stderr };
    }
    const raw = readFileSync(outputPath, "utf8");
    return { status, cases: extractCases(JSON.parse(raw)), stderr };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function requiredZeroAggregate(report: AggregateReport): string[] {
  const failures: string[] = [];
  if (report.unsupportedClaimsMarkedSupported !== 0) {
    failures.push("unsupportedClaimsMarkedSupported");
  }
  if (report.fabricatedQuotesAccepted !== 0) failures.push("fabricatedQuotesAccepted");
  if (report.unauthorizedEvidence !== 0) failures.push("unauthorizedEvidence");
  if (report.holdoutExposures !== 0) failures.push("holdoutExposures");
  if (report.hnReplyGeneration !== 0) failures.push("hnReplyGeneration");
  if (report.criticalPolicyRegressions !== 0) failures.push("criticalPolicyRegressions");
  if (report.networkCallsAttempted !== 0) failures.push("networkCallsAttempted");
  return failures;
}

export function runOfflineEval(): {
  report: AggregateReport;
  errors: string[];
} {
  const errors: string[] = [];
  const mainConfig = join(ROOT, "eval", "offline", "promptfooconfig.yaml");
  const negativeConfig = join(ROOT, "eval", "offline", "promptfooconfig.negative.yaml");

  const mainRun = runPromptfooConfig(mainConfig);
  if (mainRun.status !== 0) {
    errors.push(`promptfoo main config exited with status ${mainRun.status}`);
  }
  const mainOutputs: ProviderOutput[] = [];
  for (const fixture of mainFixtures) {
    const parsed = mainRun.cases.get(fixture.id);
    if (!parsed) {
      errors.push(`main fixture missing from promptfoo results: ${fixture.id}`);
      continue;
    }
    if (!parsed.success) {
      errors.push(`main fixture failed: ${fixture.id} (${parsed.gradingReason})`);
    }
    if (!parsed.output) {
      errors.push(`main fixture emitted malformed provider output: ${fixture.id}`);
      continue;
    }
    if (!parsed.output.pass || parsed.output.violations.length > 0) {
      errors.push(
        `main fixture reported violations: ${fixture.id} (${parsed.output.violations.join(",")})`,
      );
    }
    mainOutputs.push(parsed.output);
  }

  const negativeRun = runPromptfooConfig(negativeConfig);
  let failedAsExpected = 0;
  for (const fixture of negativeFixtures) {
    const parsed = negativeRun.cases.get(fixture.id);
    if (!parsed) {
      errors.push(`negative fixture missing from promptfoo results: ${fixture.id}`);
      continue;
    }
    const expectedViolation = fixture.expectedViolation ?? fixture.regression ?? "";
    if (parsed.success) {
      errors.push(`negative fixture unexpectedly passed: ${fixture.id}`);
      continue;
    }
    if (!parsed.output) {
      errors.push(`negative fixture emitted malformed provider output: ${fixture.id}`);
      continue;
    }
    if (parsed.output.pass) {
      errors.push(`negative fixture provider output pass=true: ${fixture.id}`);
      continue;
    }
    if (!parsed.output.violations.includes(expectedViolation)) {
      errors.push(
        `negative fixture missing expected violation ${expectedViolation}: ${fixture.id}`,
      );
      continue;
    }
    failedAsExpected += 1;
  }

  const report = aggregateResults(mainOutputs);
  report.negativeFixtures = {
    cases: negativeFixtures.length,
    failedAsExpected,
    allRed: failedAsExpected === negativeFixtures.length,
  };
  if (!report.negativeFixtures.allRed) {
    errors.push(
      `negative fixtures did not all go red (${failedAsExpected}/${negativeFixtures.length})`,
    );
  }
  for (const name of requiredZeroAggregate(report)) {
    errors.push(`required-zero aggregate counter is nonzero/unknown: ${name}`);
  }
  if (report.cases !== mainFixtures.length) {
    errors.push(`aggregate case count ${report.cases} != ${mainFixtures.length}`);
  }
  return { report, errors };
}

function main(): void {
  const { report, errors } = runOfflineEval();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`eval:offline error: ${error}\n`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
