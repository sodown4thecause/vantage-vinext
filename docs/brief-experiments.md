# Brief experiments (issue #148 / S05.3)

`lib/eval/brief-experiments.ts` is an offline, replayable experiment harness
that compares actual briefs (not just guidance strings) across three arms on
frozen, workspace-scoped snapshots.

## Experiment version and arms

Experiment version: `brief-experiment@1` (`configVersion: 1`). This is distinct
from the learning engine's promotion contract (issue #90); nothing here
activates production behavior.

- **A**: current compact contrast exemplars, no abstention gate.
- **B**: same compact contrast exemplars + abstention gate.
- **C**: same abstention gate + founder-approved contrast exemplars
  (`approvedDraftDiff` on eligible train brief-stage exemplars).

All arms share the same thread snapshot, permitted evidence snapshot, model,
generation settings, seed and `promptBudgetChars`. Contrast selection goes
through `selectCompactContrastExemplars` with `k <= 2`, train split only.
HN cases are research/links only: they are excluded with `hn_research_only` and
never generate a comment in any arm.

The brief runner is injected by the caller. The harness never calls a model or
the network itself. Every generated draft is verified through the real claim
receipt path (`verifyBrief`, `lib/verification/claim-receipts.ts`) with the
case's permitted, own-workspace evidence before it can become a blind card.
Drafts blocked by receipt policy (`abstain` or `needs_narrowing`) are counted as
verification abstentions; only cases where both B and C produced usable briefs
are matched for quality comparison.

## Isolation and stale data

- Snapshots copy only named fields and drop evidence passages belonging to
  another workspace. The runner only ever receives permitted own-workspace
  passages; foreign passages cannot affect results.
- Exemplars come from `getExemplarStore().list(workspaceId)`; holdout,
  excluded, opt-out, gate-stage and other-workspace exemplars are filtered out
  before `selectCompactContrastExemplars`.
- Used exemplars are fingerprinted at start. Cards and scoring fail closed
  (`conflict`) if an exemplar is later excluded, edited or deleted; summaries
  block promotion with `stale_exemplar` / `holdout_leakage`.

## Human review and gate

Blind cards are randomly ordered per case from the seed; the arm mapping stays
server-side in `run.orders`. Reviewers may choose `neither` (alias `none`) and
may mark a near tie; near ties are tracked separately.

The experiment gate reuses the learning engine's `promotionGate` (+10pp default
lift target) and additionally blocks on:

- missing scores (`incomplete_scoring`),
- fewer than `minScoredPairs` scored pairs (`insufficient_evidence`),
- holdout leakage (`holdout_leakage`),
- stale/edited/excluded exemplars (`stale_exemplar`),
- any critical citation or policy regression (`critical_citation_regression`,
  `critical_policy_regression`), including human flags and automated receipt
  blocks where C fails while B passes,
- absent explicit human approval (`not_approved`).

The report includes A/B gate errors, B/C paired useful-preference lift with
standard error and a 95% interval, win/loss/tie counts, near-tie count, edit
burden, cost, latency and explicit exclusion/abstention counts.

### Diagnostic Clef 2 replay

`replayPairwiseClef2` / `clef2Replay` asks an injected pairwise comparator twice
with reversed positions and flags disagreements. It is diagnostic only: it
never writes human scores, never approves a run, and never substitutes for
human approval.

## Backend limitation

The harness is **memory-only** (`Map` keyed by `workspaceId`) with a reset
helper for tests, matching the current learning engine shortcut. Persisting
experiment snapshots/runs/scores in Neon requires a separate schema/migration
and approval; this issue adds no migration, provisioning, deployment, live
spend or community action. A non-memory backend throws until that separate work
is approved.
