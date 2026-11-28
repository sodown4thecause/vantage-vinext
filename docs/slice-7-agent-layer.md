> **Archived reference: not an active plan.** See the [current product frame](product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

# Slice 7 design note: Pi Durable agent layer + scan-agent prototype

**Issue:** #7 · **ADR:** docs/adr/agentic-workspace.md · **Status:** prototype, no resources created

## Engine and pinning

Feature agents are plain Durable Objects running Pi Durable via `PiHarness`
(`agents/harness/pi`), with `Lifecycle.install(this).use(harness)` for
alarm-driven wake-up and crash/eviction recovery. Pinned exactly:
`agents@0.33.0` with `@earendil-works/pi-{durable,ai,schema}@1.5.0` and
`@earendil-works/chord@1.5.0`. One Agents SDK release = one Pi minor;
**roll forward only** (a Pi 1.5 conversation is unreadable on a 1.4 rollback).
One DO per workspace/conversation, root session `"1"`.

Layout: `lib/agents/` splits into a pure, node-testable core (`types`, `scan`,
`digest`, `approvals`, `store`, `roster`, `session-view`,
`lib/scoring/five-signals.ts`) and Workers-only DO classes (`feature-agent`,
`gtm-collector`, `five-signal-scorer`, `morning-digest`, `orchestrator`,
`registry`). The DO test lane (pool-workers) is Slice #17; until then the
pipeline logic is covered by plain vitest and the DO classes are thin shells.

## State schema

Pi owns its `pi_` tables (transcript, inbox, tasks). Ours use the `vantage_`
prefix, created idempotently in the base-class constructor:

- `vantage_conversations(url PK, operation_id, scorer_version, overall,
  draftable, ranked_at, payload JSON)` — ranked threads; dedupe key is the
  canonical URL, rescore skip set is `(url, scorer_version)`.
- `vantage_runs(operation_id PK, agent, workspace_id, status, started_at,
  finished_at, error, milestones JSON)` — resumable runs; milestones
  (`collected:<source>`, `scored`, `stored`) are idempotent per key, so an
  interrupted scan resumes from its last checkpoint and a completed
  `operationId` replays its result without re-collecting.
- `vantage_approvals(id PK, status, payload JSON)` — pending → approved /
  denied → consumed, with actor, estimate, decision time and idempotency key.
- DO KV: `vantage:profile` (ProductProfile from URL onboarding),
  `vantage:digest-cron`, `vantage:last-digest`.

## Schedule config

- Scans: hourly/daily via a **Worker cron trigger** (checkpoint list, not
  created) calling `GtmCollectorAgent.runScan` with a deterministic
  `operationId` (`cron:<workspace>:<hour>`); overlapping triggers replay.
  Per-source cursors (`nextState.cursor`) enable incremental since-last-post
  polling. The first-scan **queue** hands off `{ agentId, scan }`; the queue
  message id is the scan `operationId`.
- Digest: per-customer morning cron stored via `setSchedule`; the trigger
  itself is checkpoint-held. Digest rebuilds are derived-state writes, never
  deliveries.

## Approval flow (Pi has none — gating is ours)

Metered tools register with Pi as `replay: "unsafe"` so crash recovery never
re-runs them. Before any side effect, `createDurableApprovalGate` (the
Slice 10 `PaidCallGate` seam):

1. records a `pending` approval with the cost estimate and denies
   (`PaidCallDeniedError`, terminal — no ladder retries);
2. Liam approves/denies out of band (`decideApproval`; the future
   ApprovalCard is a view, not the authority);
3. an approved record is **consumed exactly once**, stamped with the tool
   operation id — concurrent duplicates and crash retries cannot re-spend.

Read-only tools (`list_ranked`, `build_digest`) are `replay: "safe"`.
The scan agent surfaces pending approval ids + estimates instead of retrying.

## Model boundary

Default model wiring is **held for Liam (rule 2)**: with an `AI` binding and
`VANTAGE_PI_MODEL` id present, sessions default to that Workers AI model via
`createAI` from `agents/models/pi-ai`; without both, sessions open model-less
and inert. AI SDK fallback (`agents/models/ai-sdk`) is not wired. No new keys,
gateways or provider SDKs.

## DataForSEO code-mode sharp edge (for the SEO/GEO slices)

The tiered router (ADR Section 6) rides Pi code mode: tools registered with
`callers: ["tools"]` stay hidden from the model and are reachable only from
sandboxed executor code, while the search/describe/execute surface is
model-facing. Sharp edges flagged for implementation:

- **Executor schema types**: the sandbox is isolated — endpoint schemas must
  cross as data (pi-schema JSON Schema), not closures; `structuredOutputSchema`
  is what programs calling a tool actually receive, so the executor's return
  shape must be declared or results arrive bounded/opaque.
- **Approval bridge is unproven**: Pi code-mode `requiresApproval` vs our
  durable approval runtime is a verify-at-implementation spike; paid
  execution stays disabled (fail-closed gate) until it passes.
- **Replay**: executor calls are `replay: "unsafe"`; a crashed script does not
  re-run, so per-endpoint idempotency keys must live in our run registry.
- No `agentTool()` claims for Pi: orchestration uses explicit typed DO RPC
  (see orchestrator.ts) until the agents-as-tools spike passes.

## Rule-2 checkpoint list (nothing created)

- DO namespaces + SQLite migration `v1` (`new_sqlite_classes`):
  `WORKSPACE_ORCHESTRATOR/WorkspaceOrchestratorAgent`,
  `GTM_COLLECTOR/GtmCollectorAgent`,
  `FIVE_SIGNAL_SCORER/FiveSignalScorerAgent`,
  `MORNING_DIGEST/MorningDigestAgent`.
- `AI` binding (Workers AI, paid plan) + `VANTAGE_PI_MODEL` var — final model
  choice is Liam's.
- Queue `vantage-first-scan` + consumer binding on the collector DO.
- Cron triggers: hourly collector, per-customer morning digest.
- Planned (named, not built): the remaining ADR roster in lib/agents/roster.ts.
- No secrets added; collectors reuse Slice 10's `FIRECRAWL_API_KEY` et al.
