# Client Zero scheduled checks

The seven experiment functions are described in [automations.md](automations.md). This page covers the four earlier ones.

[Issue #176](https://github.com/sodown4thecause/vantage-vinext/issues/176) and learning-loop issues #196/#201 add four Neon Functions. The schedules below are declarations in `neon.ts`. Verify deployment separately. The existing Cloudflare Worker remains the only owner of scan dispatch. None enqueues work, sends messages or calls a model: `evalreplay`, `clientzerostats` and `learningdrift` are read-only, while `calibrate` writes active rows to `gate_thresholds`.

| UTC | Trigger | Function | Output |
| --- | --- | --- | --- |
| 00:10 | `nightly-eval` | `evalreplay` | Six synthetic adapter checks with suite counts and failed check IDs |
| 00:15 | `nightly-calibrate` | `calibrate` | Per-question gate thresholds from `decision_labels`, Brier and Jev vs OpenJev agreement (#196) |
| 00:20 | `daily-client-zero` | `clientzerostats` | One workspace's scan totals for the previous UTC day |
| Mon 00:30 | `weekly-learning-drift` | `learningdrift` | 7-day skip/use/edit rates, labelled count, agreement, Brier per model and active thresholds (#201) |

Learning-loop migrations `drizzle/pending/0014_decision_calls.sql` through
`0017_exemplar_embeddings.sql` are pinned unapplied until applied on the target
branch. `calibrate` and `learningdrift` read `decision_labels`,
`gate_thresholds` and `decision_calls`; apply those migrations first, then set
`VANTAGE_LEARNING_SCHEDULES=on` to enable `nightly-calibrate` and
`weekly-learning-drift` in `neon.ts`. Fake founder workspaces are seeded
separately with `pnpm seed:fake-workspaces` (see
`docs/research/2026-12-25-dev-tool-launch-landscape.md`).

All four routes accept only a scheduled `POST /run` for the expected trigger. `parseTriggerDelivery` relies on the [Neon Functions proxy](https://neon.com/docs/compute/functions/triggers/schedule) stripping external trigger headers. Do not expose these handlers on a standalone public server. Keep local fixture requests on loopback.

## Reading a run

Inspect the Function's structured log for the job, UTC day, invocation ID and `ok`. A missing log for an expected day needs investigation in the trigger history. There is no independent liveness monitor here. Repeated deliveries recompute the same window, so use the latest result per job and day. Never sum repeated deliveries. Late scan completions can change the totals.

- **Replay.** Version 1 uses fixed inputs, outputs and evidence dates. Clef Flash checks the shadow decision with and without founder context. Clairic verifies units and rejects a fabricated quote. Clef 2 checks a supported claim and an invented span through the verifier. A failed assertion, empty suite or execution error returns HTTP 500. This checks adapter behavior only. It cannot measure current model accuracy or the human benchmark.
- **Report.** Set `CLIENT_ZERO_WORKSPACE_ID` to the approved workspace UUID for the target branch in a private environment file. Never derive it from an incoming request. Neon supplies the branch's `DATABASE_URL`. Use a branch with the existing `scan_runs`, `threads`, `scan_picks` and `thread_decisions` schema. The report counts runs by `created_at` in the half-open UTC interval, with done, partial, failed, pending and capped counts. `recordedCostUsd` is the sum recorded by scan jobs in decimal dollars. Failed or unfinished runs may understate spend. Read, relevant and picked totals count documents across runs and can include duplicates. They cannot establish founder usefulness, conversions or billed spend. The same window also reports `threadsSaved` (threads created by `created_at`), `picksSaved` (scan picks created by `created_at`), and `decisionsRecorded` (thread decisions updated by `updated_at`) with per-action counts `decisionsUse`, `decisionsEdit`, `decisionsNotForMe` and `decisionsSkip`. Decisions are latest-choice upserts, so they are counted in the window when last updated rather than first chosen; counts are rows, not distinct people or outcomes.
- **No data.** `no_runs` with null sums means the configured workspace had no scan runs in that window; saved-thread, pick and decision counts are still reported independently and are zero when there are no rows. Verify the ID and scan schedule. `incomplete` includes failed, partial, pending or capped runs. A successful reporting request can describe failed scans. Missing configuration or query errors give a generic HTTP 500. No raw evidence, customer identity, workspace ID or database errors belong in logs.

## Verification and rollout

Run `pnpm exec vitest run test/neon-schedules.test.ts test/clef-flash-shadow.test.ts test/clairic-extractor.test.ts test/clef2-judge.test.ts` for local contracts. The tests construct deliveries and fake the database. Keep production credentials out of local tests.

Before deployment, confirm the project, branch, workspace mapping, trigger support, compute budget and explicit approval for all four Functions, all four schedules and the report setting. Apply pending migrations `0014_decision_calls.sql`, `0015_gate_thresholds.sql`, `0016_learning_pairwise.sql` and `0017_exemplar_embeddings.sql` before enabling the learning schedules. Review the entire Neon configuration plan for unrelated changes, including auth and gateway settings. Avoid applying unrelated service changes. No new bucket, model key or Cloudflare binding is required; the new tables/columns are those pending migrations.

After an authorized rollout, verify all four trigger deliveries in the Neon logs. Compare the report against the same workspace and date in Postgres, and verify direct requests without a trigger are rejected. Record the branch, deployed revision and invocation results separately from CI. If a job fails, disable only its schedule with approval and verify the next delivery stops. Removing a trigger from local configuration alone does not disable an existing remote schedule.
