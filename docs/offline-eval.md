# Offline Promptfoo regressions (#145)

Reproducible offline checks against the **real** Vantage modules, with no
private corpus and no external service:

- `lib/gate/abstention-gate.ts` — `evaluateAbstentionGate`
- `lib/exemplars/retrieval.ts` — `selectCompactContrastExemplars`
- `lib/verification/reply-brief.ts` — `verifyReplyBrief`
- `lib/verification/claim-receipts.ts` — `verifyBrief`, `extractClaims`, `hashDraft`

Promptfoo is a **dev-only** dependency (`promptfoo@0.128.0`). The eval lives in
`eval/offline/` and `scripts/eval/` and is not imported by app routes or the
Worker bundle.

## Local reproduction

```bash
pnpm install --frozen-lockfile
pnpm eval:offline
```

`pnpm eval:offline` (`tsx scripts/eval/offline.ts`) runs two Promptfoo configs:

1. `eval/offline/promptfooconfig.yaml` — synthetic main fixtures, all must pass.
2. `eval/offline/promptfooconfig.negative.yaml` — deliberately failing fixtures,
   every one must go red with its named violation.

To run the unit/command checks without other suites:

```bash
pnpm exec vitest run test/eval-offline.test.ts
```

Promptfoo runs with `--no-cache --no-table --no-progress-bar --no-share
--no-write`, a per-run temp result file (deleted afterward), an isolated
`PROMPTFOO_CONFIG_DIR`, `IS_TESTING=true` (in-memory Promptfoo DB), and
telemetry/update/sharing/remote-generation disabled:

```text
PROMPTFOO_DISABLE_TELEMETRY=1
PROMPTFOO_DISABLE_UPDATE=1
PROMPTFOO_DISABLE_REMOTE_GENERATION=true
PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION=true
PROMPTFOO_DISABLE_SHARING=1
PROMPTFOO_SELF_HOSTED=1
```

The TypeScript provider (`eval/offline/provider.ts`) wraps every Vantage call
in a fail-closed offline network guard (`eval/offline/network-guard.ts`) that
replaces `fetch` with a throwing stub for the duration of the call. No paid
graders or model-graded assertions are configured; only deterministic
`javascript` assertions (`eval/offline/assertion.mjs`) run.

## Fixtures and privacy

Fixtures in `eval/offline/fixtures.ts` are synthetic and local. Promptfoo test
vars contain only `caseId` (no raw case text), provider output is a compact
safe envelope (checks, violation codes, aggregate metrics), and the runner
prints only the aggregate JSON report. Temporary Promptfoo result files are
deleted in a `finally` block; `.promptfoo/` and `eval/offline/.results/` are
gitignored.

Negative fixtures prove the checker goes red for each required regression:
HN reply generation, fabricated quotes, unauthorised evidence, holdout
exposure, unsupported claims marked supported, critical policy regression, and
an attempted outbound network/model call.

## Aggregate report

The command prints aggregate-only JSON including:

- `surfaceSkipConfusionByPlatform` — surface/skip confusion counts for non-HN
  platforms (`reddit`, `x`), with `falseSkipRate`
- `trap` and `tie` performance (`cases`, `passed`, `passRate`)
- `evidenceRanking`, `evidenceCoverage`, `receiptCoverage`
- `unsupportedClaimsMarkedSupported`, `fabricatedQuotesAccepted`,
  `unauthorizedEvidence`, `holdoutExposures`, `hnReplyGeneration`,
  `criticalPolicyRegressions`, `networkCallsAttempted`
- `latencyMs` and `actualCostUsd` (zero offline, no provider calls)
- `negativeFixtures` (`failedAsExpected`, `allRed`)
- `humanPreference: "unknown"` — no weak labels are substituted for human
  preference

A missing denominator is reported as `null` (unknown), never `0`. In CI the
`offline-eval` job in `.github/workflows/ci.yml` runs `pnpm eval:offline`
alongside the existing checks, without changing branch protection.

## Unverified items

- Real Promptfoo CLI behaviour in GitHub Actions (run locally here; CI job uses
  the same Node 22 / pnpm commands).
- No real model or paid grader calls are made, so model quality, real-world
  accuracy, and production cost/latency remain unknown; this suite measures
  deterministic Vantage logic and synthetic fixture outcomes only.
- Human preference is not measured.
