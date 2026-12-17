# Developer benchmark validation and review workflow (#144)

This document covers the offline, permission-aware validation workflow for the
developer benchmark. It is **not** a collection or licensing grant: it records
what approved intake may supply, validates the manifest, and reports actual
coverage honestly (including zero). Blinding comes from #143; approved intake
and source identity follow #85/#87. No live platform policy is extended here.

## Versioned manifest and offline validator

`lib/eval/benchmark-manifest.ts` defines `contextfordev.developer-benchmark-manifest`
schema version `1.0.0` and source registry version `1.0.0`.

Every fresh and old case row records:

- stable row ID and `corpus` (`fresh` or `old`);
- source (`x`, `reddit`, `hacker-news`, `devto`, `stackoverflow`,
  `github-discussions`, `other`) and registry version;
- source identity: canonical URL, thread ID, **required nullable parent ID**,
  community and publication/collection timestamps;
- resolved status (`resolved`, `unresolved`, `unknown`);
- rights: status/basis, permitted excerpt kinds and max excerpt length;
- retention: retention days, `deleteAfter`, optional `sourceDeletedAt`;
- permitted excerpts bounded by both row rights and the source registry;
- label provenance: `human-reviewed` (reviewer, reviewed date, `blinded: true`),
  `agent-label` (model, no human reviewer), or explicit `unlabeled`;
- overlapping slice tags (`non-hn-skip`, `trap`, `near-tie`,
  `obsolete-claim`, `disguised-promo`) and privacy `public-permitted`;
- optional duplicate/cross-post/related links for grouping.

Rows whose source is not in the approved registry are rejected
(`unapproved-source`). Rows with unknown/denied rights, excerpts outside
permitted kinds/length, retention beyond a source policy, invalid date order,
missing provenance consistency, or a `non-hn-skip` slice on Hacker News are
also rejected. Hacker News is research-only and only permits title/metadata
excerpts; no row grants live collection.

The optional manifest `holdout` pins a target of 80 and the frozen case IDs;
the validator checks membership, group atomicity and deterministic newest
ordering. The manifest also carries `exclusions` and `deletions`; a completed
deletion that still appears in cases is rejected. Old cases live in a separate
`oldCases` array with `corpus: "old"`, and overlap with fresh IDs is rejected.

### Private material outside git

Manifest rows are schema-locked to `privacy: "public-permitted"`; a private row
is rejected (`private-material-not-permitted`). Use
`findPrivateMaterialViolations()` to assert that sidecar material (raw posts,
spot-check keys, agent notes) is declared `outside-git`, does not resolve
inside the repository, and is not in the tracked file list. Keep such files in
a private location outside the worktree.

### CLI

Offline only (reads a local JSON file, never network/database):

```sh
pnpm exec tsx scripts/eval/benchmark-manifest.ts validate path/to/manifest.json
pnpm exec tsx scripts/eval/benchmark-manifest.ts coverage path/to/manifest.json
pnpm exec tsx scripts/eval/benchmark-manifest.ts freeze path/to/cases.json
```

`validate` prints `{ valid, issues }` and exits non-zero when invalid.
`coverage` and `freeze` print JSON reports.

## First-pass review workflow

`lib/eval/benchmark-review.ts` ships the review workflow before labels exist:

1. `buildReviewArtifacts()` selects ten spot checks and emits a blank review
   pack with **new IDs** (`spot-001` … `spot-010`), no scores, no model answers
   and no agent labels. The mapping and original agent judgments are returned
   separately (`agentJudgmentsArchive.labelOrigin === "agent"`) and preserved
   untouched.
2. A human reviewer fills each record with `decision` (`surface`/`skip`) plus
   `decisionReason`, `best`, `worst`, and `tieOrAlternate`
   (`kind: tie|alternate|none` plus `ref` and `reason`), with a reviewer ID,
   timestamp and `blinded: true`. `parseSpotCheckReview()` enforces the fields
   and tie/alternate rules.
3. `buildDisagreementReport()` compares reviews to the preserved agent
   judgments on decision, best, worst and tie/alternate, lists disagreements
   and missing reviews (never invented), and attaches `adjudications`
   (`resolution`, `finalDecision`, `finalReason`, adjudicator/date) with an
   `unadjudicatedCount`.
4. `validateBlankReviewPack()` and `findReviewerLeakage()` fail closed if a
   pack contains forbidden score/model-answer/agent keys or any agent reason,
   model name or judgment value.

## Coverage and documented shortfall

`lib/eval/benchmark-coverage.ts` pins the target:

| Source bucket | Target |
| --- | ---: |
| X | 50 |
| Developer Reddit | 60 |
| Hacker News | 30 |
| DEV.to | 25 |
| Stack Overflow | 20 |
| GitHub Discussions/other | 15 |
| **Total** | **200** |

Overlapping slices targets: 60 non-HN skips, 40 traps, 30 near-ties, 20
obsolete claims, 20 disguised promos. Keep 36 old cases in the separate corpus
(target recorded separately).

`buildCoverageReport()` reports actual coverage after exclusions and
deletions. Only rows with permitted rights and a fresh `human-reviewed` label
count. Missing rights/labels, agent-only labels and unapproved sources are
listed in `disqualified` and `shortfallReasons`; missing targets stay as
shortfalls. An empty dataset reports 0 actual coverage and the full shortfall —
rows are never invented. Hacker News cases never count toward the non-HN skip
slice.

## Holdout freeze, leakage, exclusions and deletion

`lib/eval/benchmark-split.ts`:

- `groupRelatedCases()` groups duplicates (`duplicateGroup`), cross-posts
  (`crossPostOf`), related conversations (`relatedIds`) and comments sharing a
  source thread, transitively, deterministically, and rejects dangling links.
- `freezeNewest()` freezes the newest **80** cases as unseen, always taking
  whole groups; it reports `achieved`, `overshoot` and `shortfall` instead of
  splitting groups or inventing rows. Reordering input yields the same split
  (reproducible).
- `createHoldoutGuard()` blocks frozen IDs from `retrieval`, `tuning` and
  `learned-example` usage; `findGroupLeakage()` detects any group crossing the
  holdout boundary.
- `applyExclusions()` removes excluded IDs or source keys and reports
  unmatched requests.
- `applyDeletions()` removes a case and its whole related group (comments,
  duplicates, cross-posts) and records a content-free tombstone ledger.
- `splitFreshAndOld()` / `assertOldCasesSeparate()` keep the 36 old cases
  separate from the fresh target.

## Candidate sources (documented, not permission)

These are candidates to evaluate under the existing approved intake; coverage
in an external catalogue is **not** permission to collect, retain or excerpt.
No live platform action, posting, voting, DM or policy extension follows from
this document.

- **X Community Notes** — evidence-rating and helpfulness examples:
  <https://github.com/twitter/communitynotes>. Any use still requires approved
  X intake and rights records; no posting or live API expansion.
- **Reddit / Hacker News codebook** — low-effort taxonomy and coding frame:
  <https://zenodo.org/records/20633643>. Use as a labelling/method reference
  for the Reddit/HN codebook; HN remains research-only.
- **DEV.to article/comment trees** — article plus comment-tree structure:
  <https://huggingface.co/datasets/teleren/devto>. Still requires approved
  DEV.to intake and permitted excerpts.
- **SOTorrent** — Stack Overflow post revisions/history:
  <https://zenodo.org/records/4415593>. Useful for obsolete-claim and revision
  slices under Stack Overflow attribution terms.
- **Stack Exchange pairs** — question/answer pairs:
  <https://huggingface.co/datasets/lvwerra/stack-exchange-paired>. Candidate
  for near-tie/alternate pairing experiments under Stack Overflow rights.

Alexandria coverage is not permission either; every row must pass the manifest
validator's approved-source and rights checks. Do not extend live platform
policy from these references.

## Verification

```sh
pnpm exec vitest run test/eval-benchmark-*.test.ts
pnpm typecheck
```

Tests use synthetic fixtures only (invented threads, URLs and reviewer IDs).
