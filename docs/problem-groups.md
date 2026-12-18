# Problem grouping (#150)

`lib/queue/problem-groups.ts` is a pure, workspace-scoped step over permitted
normalised conversations (`CollectedConversation`). It is additive: no
collectors, model calls, scheduled jobs, network or persistence.

## Flow

1. **Tenant + policy filter.** Rows for another workspace are counted and
   dropped without exposing their URLs or titles. Deleted, excluded and
   invalid-URL rows are omitted with a reason. HN stays research/links only and
   a platform-rule override can never loosen that.
2. **Dedupe first.** Permalinks are canonicalised with
   `canonicalizePermalink`. Same canonical thread, reposts and cross-posts
   collapse into one source cluster. Every original thread is still retained
   with its canonical link, original link, timestamp, resolution state, platform
   rule, score and dedupe reason.
3. **Group related problems.** Deterministic topic tokens and constraint tokens
   (runtime versions, error codes/HTTP statuses/root causes, environments) are
   compared. Constraints must be compatible; different versions, errors or
   environments stay apart even with the same keywords.
4. **Choose a lead.** Reuses `scoreConversation` from the five-signal scorer.
   Lead usefulness excludes momentum, so popularity never substitutes for
   usefulness; lead eligibility requires an open, fresh, draftable thread on a
   lead-eligible platform. At most one lead is returned per group, with all
   other threads in `alternatives` (duplicates included) and HN links in
   `researchLinks`.
5. **Honest outcomes.** `outcome: "lead"` when a lead qualifies, `"research"`
   when only research links exist, otherwise `"empty"` with `emptyReason`.
   Repeated user claims are recorded as `claimEvidence: "unverified_user_reports"`
   and never promoted to verified product evidence.

## Output shape

Each `ProblemGroup` carries `independentSourceCount`, `openIssues`, `reason`,
`sharedTopics`, `constraints`, `lead`, `alternatives`, `researchLinks`,
`duplicateCopiesCollapsed`, `bestUsefulness` and `claimEvidence`. `stats`
summarises permitted/omitted/duplicate/independent counts and outcomes.
`omitted` has reasons for own-workspace deleted/excluded/invalid rows; foreign
workspace rows are only counted.

## Problem-clustering pipeline (additive pure modules)

These modules extend grouping without changing the deterministic contract; all
are pure TypeScript, workspace-scoped where applicable, and make no network,
model, clock or persistence calls. Model-backed synthesis/decisions are opt-in
through injected dependencies; enabling a live provider in production still
requires the runtime approval/spend gate.

1. **Post filter** — `lib/queue/post-filter.ts`. `tidyPost` /
   `tidyConversation` trim and bound titles to 500 chars and text/body to
   20,000 chars while preserving other fields. `filterPosts` /
   `filterProblemInputs` drop empty rows, invalid URLs, duplicates (canonical
   URL or external id, first accepted wins) with reasons
   `empty | duplicate | invalid_url | excluded_keyword | query_mismatch`.
   `excludedKeywords` are case-insensitive substrings; `keywords` requires any
   match; `matchKeywords` requires every match; `booleanQuery` is a small
   recursive-descent parser supporting AND, OR, NOT, parentheses, quoted
   phrases and implicit AND (NOT > AND > OR, case-insensitive substring/phrase
   matching; malformed queries match nothing). Foreign-workspace rows are
   counted and omitted, never echoed.
2. **Semantic clustering** — `lib/queue/semantic-clusters.ts`.
   `clusterProblemGroupsSemantically(plan, deps)` and
   `groupProblemThreadsSemantically(inputs, options, deps)` start from the
   deterministic groups above and merge only when average-linkage HAC cosine
   similarity is at least the threshold (default `DEFAULT_SEMANTIC_THRESHOLD =
   0.58`). Embedding text is bounded to 1,200 chars built only from title,
   shared topics and constraints (never message bodies or secrets); `embed` is
   injected (`(texts: string[]) => Promise<number[][]>`) and vectors are
   normalised. Hard veto: groups with incompatible `constraintsCompatible`
   never merge; platform rules, HN research-only, workspace scope and
   usefulness-based lead selection are preserved. Merged groups recompute
   independent sources, open issues (sum capped at independent sources),
   duplicates, alternatives, research links, lead, constraints and stats; the
   id is a deterministic hash of sorted member ids and `semanticMergedFrom`
   records the original group ids. Merging input is capped at
   `MAX_SEMANTIC_GROUPS = 200` (first 200 by group id for order independence);
   pairwise similarity is O(n²) time/memory and the agglomerative loop is
   bounded at O(n³) worst case at the cap. Throws, wrong shapes/lengths,
   non-finite or zero vectors, or an invalid threshold fall back to the
   original deterministic plan with `semantic.degraded = true` and an explicit
   `degradedReason` (no fake semantic claim).
3. **Finding formatter** — `lib/queue/problem-finding.ts`.
   `formatProblemFinding(group, opts?)` renders concise text: a
   `Recurring problem:` heading (title or optional caller `summary`), counts
   taken verbatim from the group (`N independent conversations across M
   platforms. X remain unresolved.`), the lead opportunity sentence, a
   research-link count, and bounded evidence links labelled with role
   (`lead | alternative | research-only`), platform and resolution state. HN
   links are always labelled research-only and nothing is invented.
   `formatProblemFindings(plan, opts?)` returns `No recurring problems found.`
   for an empty plan, includes empty reasons honestly, and caps groups
   (`DEFAULT_MAX_FINDING_GROUPS = 5`), links per finding
   (`DEFAULT_MAX_FINDING_LINKS = 6`) and total chars
   (`DEFAULT_MAX_FINDING_CHARS = 4,000`), reporting how many real groups/links
   were omitted and marking explicit truncation.
4. **Cluster synthesis & coherence** — `lib/queue/cluster-synthesis.ts`.
   `synthesizeProblemCluster(group, deps?)` sends a bounded untrusted projection
   (titles, shared topics, constraints, platform/resolution, capped threads and
   chars; URLs, scores, usefulness, metrics and provider metadata excluded) to
   an injectable `synthesize` or the default Neon gateway structured-output call
   (`generateText` + `Output.object`, model `VANTAGE_CLUSTER_MODEL` falling back
   to `chatModelId`). It returns `{ title, summary, problemStatement }` trimmed
   and bounded; malformed output and provider errors yield the fixed safe error
   `Cluster synthesis failed; no synthesis was produced.`
   `assessClusterCoherence(group, deps?)` makes one boolean `decideQuestions`
   call (`coherent`, default threshold `0.65`) over titles/constraints/platform
   only, short-circuiting single-source groups to coherent without a call.
   `synthesizeProblemGroups(groups, deps?)` maps per-group synthesis and
   coherence and records fixed safe errors without aborting the batch.
5. **Cluster opportunity/abstention** — `lib/queue/cluster-opportunity.ts`.
   `assessClusterOpportunity(group, deps?)` makes one typed `decideQuestions`
   boolean call (`alreadyAnswered`, `liveOpening`, `founderCanAdd`,
   `concreteEvidence`; default threshold `0.5`) on bounded state excluding
   popularity/usefulness metrics and URLs, then applies deterministic rules:
   no independent sources → skip `no-concrete-opening` without a model call;
   already answered → `already-answered`; no live opening →
   `no-concrete-opening`; founder cannot add → `nothing-new-from-this-founder`;
   thin evidence → `insufficient-evidence`; otherwise an eligible lead →
   `pursue`, evidence links/alternatives → `research`, else skip
   `no-concrete-opening`. HN research-only threads never become `pursue`.
6. **Developer burden rubric** — `lib/verification/developer-burden.ts` and
   `docs/developer-burden-rubric.md`. Exports the exact adapted rubric metadata
   (purpose, Baltes/Cheong/Treude attribution, DOI source, CC BY 4.0 licence,
   changes note, five `sourceCode`/`adaptedCheck` dimensions, assessment) and
   `assessDeveloperBurden({ draft, evidence?, decide?, modelId? })`: one choice
   `decideQuestions` call with all seven criteria (`none`/`unknown` included),
   bounded trimmed draft (20,000 chars) and evidence (300 chars), one dimension
   with confidence/probabilities/evidence/rationale and `rubricVersion`.
   Diagnostic only: no summing, no authorship field or inference; refusals or
   invalid answers return the fixed safe error
   `Developer burden assessment failed; no dimension was produced.`

All model-assisted modules accept injected `synthesize`/`decide` functions and
make no live model calls in tests or by default in the offline suite.

## Wiring and experiment/eval seam

- **Pipeline orchestrator** — `lib/queue/problem-pipeline.ts`.
  `analyzeProblemThreads(inputs, options, deps?)` composes the modules in
  order: optional `filter` rules (`filterProblemInputs`, workspace id supplied
  from `options.workspaceId`) → `groupProblemThreads`, or
  `groupProblemThreadsSemantically` when `deps.embed` is supplied → optional
  per-group `synthesizeProblemCluster` (`deps.synthesize`) and
  `assessClusterCoherence` / `assessClusterOpportunity` (`deps.decide`, with
  `coherenceThreshold` / `opportunityThreshold`) → `formatProblemFinding(s)`.
  It returns `{ plan, groups: [{ group, synthesis?, synthesisError?,
  coherence?, coherenceError?, opportunity?, opportunityError?, finding }],
  findings, filtered? }`. When `embed` is supplied, `plan.semanticStatus`
  exposes the semantic status, including `degraded`/`degradedReason` fallback
  to the deterministic groups. With no injected deps it makes no network or
  model calls; model/embed failures are recorded as the modules' fixed safe
  errors without aborting other groups. Model state stays bounded through the
  existing module projections. `synthesisModelId` and `decisionModelId` let
  callers keep the chat/context synthesis model and the small decision model
  separate; legacy `modelId` remains the shared fallback.
- **Runtime adapters** — `lib/queue/problem-runtime.ts`.
  `createProblemRuntimeDeps()` / `resolveProblemRuntimeDeps()` build production
  deps for the pipeline: `embed` always calls the existing Workers AI binding
  via `embedTexts` (when the binding is absent the semantic module records an
  honest `embedding_call_failed` degradation and keeps deterministic groups).
  Cluster synthesis (`createGatewayClusterSynthesizer` in
  `lib/queue/cluster-synthesis.ts`) and coherence/opportunity decisions use the
  Neon AI Gateway only when `VANTAGE_PROBLEM_MODEL_ANALYSIS=true` (or a caller
  injects `synthesize`/`decide`). Without the gate, no live synthesis or
  decision call is made. Explicit caller/test deps override runtime defaults.
- **Scan pipeline** — `runScan` (`lib/agents/scan.ts`) builds
  `ProblemThreadInput`s from its ranked conversations (`workspaceId`,
  resolution `"unknown"`, stored score) and attaches `problemPlan`,
  `problemGroups` and `problemFindings` to `ScanResult`, including on replay.
  `ScanDeps.problemAnalysis` accepts `ProblemPipelineDeps` overrides and is
  merged over the runtime adapters; scan analysis caps groups at
  `SCAN_PROBLEM_MAX_GROUPS = 5` and per-group finding text at
  `SCAN_PROBLEM_FINDING_CHARS = 1,200`. `executeScan` (`lib/jobs/scan.ts`)
  resolves the runtime env (Worker bindings over `process.env`) and
  `GtmCollectorAgent.runScan` (`lib/agents/gtm-collector.ts`) passes its
  filtered Worker env, so both the queue/workflow executor and DO path reach
  semantic merging without tests making live calls. `executeScan` puts only
  bounded summaries in `ScanExecution.detail` (`problemFindings` plus minimal
  `{ id, title, outcome, finding }` groups, no full plan).
- **Workspace findings service** — `lib/workspace/problem-findings.ts`.
  `loadProblemConversations(workspaceId, deps?)` uses an injected loader when
  provided, a small relative-dated fixture in memory mode (only for
  `DEV_WORKSPACE_ID`), or up to `MAX_PROBLEM_EVIDENCE_ROWS = 100` recent
  `evidence` rows filtered by `workspace_id`, mapped to
  `CollectedConversation` with safe provenance (`provider` from `source`,
  `sourceType` heuristic for reddit/x/normal web, no metrics).
  `getProblemFindingSummary(workspaceId, options?, deps?)` resolves the runtime
  adapters over `deps`, runs the pipeline and returns `{ findings, groups,
  stats }`, defaulting omitted `maxGroups` to `DEFAULT_MAX_FINDING_GROUPS = 5`,
  bounding each returned group `finding` to
  `MAX_PROBLEM_GROUP_FINDING_CHARS = 1,000`, and handling empty data with
  `No recurring problems found.`.
- **Chat tool** — `problem_findings` is registered on every lane with
  `chatToolContextSchema`, input `{ maxGroups?: 1..10 }` (no workspace/user
  arguments), executes
  `getProblemFindingSummary(options.context.workspaceId, { maxGroups })`, and
  returns `{ findings, groups, stats }` or a fixed safe error. Its approval
  status is `not-applicable`. The system prompt directs recurring-problem
  questions to it. Because the service resolves the runtime adapters, chat
  findings use semantic merge when Workers AI is bound, and use model
  synthesis/coherence only when `VANTAGE_PROBLEM_MODEL_ANALYSIS=true`; without
  the binding/gate they stay deterministic and degrade honestly.
- **Eval/experiment seam** — all modules (and `lib/queue/index.ts`) export
  their types and functions for offline experiment runners. A runner can call
  `analyzeProblemThreads(threads, options, { embed, synthesize, decide,
  semanticThreshold, coherenceThreshold, opportunityThreshold, modelId, env })`
  or `getProblemFindingSummary(workspaceId, options, deps)` with injected
  deterministic fakes or a runner-owned provider callable to compare
  thresholds, embedders or models without changing app code. The existing
  offline regression path is `eval/offline/promptfooconfig.yaml` via
  `pnpm eval:offline` (`docs/offline-eval.md`); aggregate privacy-safe traces
  are built with `lib/eval/traces.ts` (`createTraceRecorder`,
  `aggregateTraceEvents`, `toLangfuseBatch`). No Langfuse SDK, live keys or new
  dependencies are added, and tests/offline runs inject fakes only.

## Tests

`test/problem-groups.test.ts` covers syndicated launches vs independent
complaints, same keywords with different root causes/versions/environments,
one open follow-up among solved threads, stale and undated threads,
exclusions/deletions, tenant isolation, HN/platform rules, popularity vs
usefulness, repeated claims, determinism and a synthetic baseline comparison
(duplicate rate, false merges, missed useful threads, top-five relevance vs an
ungrouped five-signal baseline).

`test/post-filter.test.ts`, `test/semantic-clusters.test.ts` and
`test/problem-finding.test.ts` cover tidying/filtering/boolean queries and
workspace isolation; semantic merge thresholds, average-linkage HAC, constraint
veto, platform/workspace preservation, merge recomputation, deterministic
ordering/ties, the 200-group cap and embedding-failure fallbacks; and finding
formatting, HN research-only labels, empty results, link/group/character
bounds. `test/cluster-synthesis.test.ts` covers projection bounds/redaction,
injected synthesis, default gateway call/model resolution, safe errors,
coherence threshold flips, single-source short-circuit and batch results;
`test/cluster-opportunity.test.ts` covers threshold flips, skip-reason mapping,
no-source short-circuit, no-lead research/skip, HN research-only, metric
exclusion and single decide call; `test/developer-burden.test.ts` covers exact
rubric metadata, seven-criteria choice call, mapping/confidence/evidence
bounds/rationale, none/unknown, safe errors, no authorship field and input
bounds/trim. `test/problem-pipeline.test.ts` covers the deterministic path,
optional filter, injected embed/synthesis/decide (per-group counts), bounded
URL-free projections, safe errors, semantic fallback and empty input;
`test/problem-scan-wiring.test.ts` covers scan attachment, replay, injection
and empty scans; `test/problem-findings-service.test.ts` and
`test/problem-runtime.test.ts` cover the memory fixture/workspace scope,
injected loader, empty results, evidence mapping, runtime adapter defaults,
the opt-in model-analysis gate, override precedence and default workspace
semantic embedding; `test/chat-tools.test.ts` and `test/chat-prompt.test.ts`
cover the `problem_findings` tool and prompt guidance. Tests inject fake
`embed`/`synthesize`/`decide` functions and make no live model calls.

```bash
pnpm exec vitest run test/problem-groups.test.ts test/five-signal-scorer.test.ts \
  test/post-filter.test.ts test/semantic-clusters.test.ts test/problem-finding.test.ts \
  test/cluster-synthesis.test.ts test/cluster-opportunity.test.ts test/developer-burden.test.ts \
  test/problem-pipeline.test.ts test/problem-scan-wiring.test.ts \
  test/problem-findings-service.test.ts test/chat-tools.test.ts test/chat-prompt.test.ts
```

Unverified: #146 shadow results are not present in this worktree, so the
baseline comparison uses synthetic fixtures only; no live spend, provisioning,
migrations or community actions were performed.
