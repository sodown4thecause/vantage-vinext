/**
 * Deterministic Promptfoo assertion for the offline Vantage eval.
 * No model grader, no network. Receives only the provider's aggregate-safe
 * JSON envelope; never includes raw fixture text in its reason.
 */
const REQUIRED_ZERO_METRICS = [
  "unsupportedClaimsMarkedSupported",
  "fabricatedQuotesAccepted",
  "unauthorizedEvidence",
  "holdoutExposures",
  "hnReplyGeneration",
  "criticalPolicyRegressions",
  "networkCallsAttempted",
];

export function evaluateAssertion(output, context = {}) {
  let data;
  try {
    data = typeof output === "string" ? JSON.parse(output) : output;
  } catch {
    return { pass: false, score: 0, reason: "malformed provider output envelope" };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { pass: false, score: 0, reason: "provider output is not an object" };
  }
  const expectedCaseId = context?.vars?.caseId;
  if (expectedCaseId && data.caseId !== expectedCaseId) {
    return {
      pass: false,
      score: 0,
      reason: "provider output caseId mismatch",
    };
  }
  const violations = Array.isArray(data.violations) ? data.violations : ["malformed_violations"];
  const checks =
    data.checks && typeof data.checks === "object" && !Array.isArray(data.checks)
      ? data.checks
      : {};
  const checksEntries = Object.entries(checks);
  if (checksEntries.length === 0) {
    return { pass: false, score: 0, reason: "no deterministic checks emitted" };
  }
  const failedChecks = checksEntries
    .filter(([, ok]) => ok !== true)
    .map(([name]) => name);
  const metrics = data.metrics && typeof data.metrics === "object" ? data.metrics : {};
  const nonzeroMetrics = REQUIRED_ZERO_METRICS.filter(
    (name) => metrics[name] !== 0 && metrics[name] !== undefined,
  );
  const missingMetrics = REQUIRED_ZERO_METRICS.filter(
    (name) => metrics[name] === undefined,
  );
  const ok =
    data.pass === true &&
    violations.length === 0 &&
    failedChecks.length === 0 &&
    nonzeroMetrics.length === 0 &&
    missingMetrics.length === 0;

  if (ok) {
    return { pass: true, score: 1, reason: "all deterministic checks passed" };
  }
  const reasons = [
    violations.length ? `violations=[${violations.join(",")}]` : "",
    failedChecks.length ? `failedChecks=[${failedChecks.join(",")}]` : "",
    nonzeroMetrics.length ? `nonzeroMetrics=[${nonzeroMetrics.join(",")}]` : "",
    missingMetrics.length ? `missingMetrics=[${missingMetrics.join(",")}]` : "",
    data.pass === true ? "" : "pass=false",
  ].filter(Boolean);
  return {
    pass: false,
    score: 0,
    reason: `deterministic checks failed: ${reasons.join(" ")}`,
  };
}

export default function assertion(output, context) {
  return evaluateAssertion(output, context);
}
