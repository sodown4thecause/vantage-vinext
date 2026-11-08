# Slice 7 design note: Pi Durable agent layer + scan-agent prototype

**Issue:** #7, hardened by #20 · **ADR:** docs/adr/agentic-workspace.md · **Status:** prototype, no resources created

## Engine and pinning

Feature agents are plain Durable Objects running Pi Durable via `PiHarness`
(`agents/harness/pi`), with `Lifecycle.install(this).use(harness)` for
alarm-driven wake-up and crash/eviction recovery. Pinned exactly:
`agents@0.33.0` with `@earendil-works/pi-{durable,ai,schema}@1.5.0` and
`@earendil-works/chord@1.5.0`. One Agents SDK release = one Pi minor;
**roll forward only** (a Pi 1.5 conversation is unreadable on a 1.4 rollback).
One DO per workspace/conversation, root session `"1"`.

Layout: `lib/agents/` splits into a pure, node-testable core (`types`, `scan`,
`score-batch`, `digest`, `approvals`, `store`, `queue-consumer`, `roster`,
`session-view`, `lib/scoring/five-signals.ts`) and Workers-only DO classes
(`feature-agent`, `gtm-collector`, `five-signal-scorer`, `morning-digest`,
`orchestrator`, `registry`). `queue-consumer.ts` is a proper Worker `queue()`
handler, not a DO consumer method; it stays unwired until its bindings are
approved. The DO test lane (pool-workers) is Slice #17; until then the pipeline
logic and Worker queue retry/ack behavior are covered by plain vitest.

## State schema

Pi owns its `pi_` tables (transcript, inbox, tasks). Ours use the `vantage_`
prefix, created idempotently in the base-class constructor:

- `vantage_conversations(url PK, operation_id, scorer_version, overall,
  draftable, ranked_at, payload JSON)` — ranked threads; dedupe key is the
  canonical URL, rescore skip set is `(url, scorer_version)`.
- `vantage_runs(operation_id PK, agent, workspace_id, status, started_at,
  finished_at, error, milestones JSON)` plus `vantage_scan_run_state(operation_id
  PK, request JSON, checkpoints JSON, result JSON)` — immutable scan input,
  raw/scored per-source batches, failures, cursors and the complete original
  result. An interrupted scan resumes from source checkpoints; a completed
  `operationId` faithfully replays that stored result, not current rankings.
- `vantage_source_cursors(workspace_id, source_id, cursor, updated_at)` —
  durable per-source next-poll state, advanced only after raw collection is
  checkpointed. A collector failure leaves the prior cursor intact.
- `vantage_approvals(id PK, status, payload JSON)` — operation-scoped attempts:
  pending → approved / denied → consumed, or consumed → failed after an
  ambiguous execution error. Failed attempts require a new explicitly approved
  attempt; no grant is a standing spend budget.
- DO KV: `vantage:profile` (ProductProfile from URL onboarding),
  `vantage:digest-cron`, `vantage:last-digest`. No deployed DO needs migration
  for this undeployed prototype's state-shape changes.

## Schedule config

- Scans: hourly/daily via a **Worker cron trigger** (checkpoint list, not
  created) calling `GtmCollectorAgent.runScan` with a deterministic
  `operationId` (`cron:<workspace>:<hour>`); overlapping triggers replay.
  Per-source cursors (`nextState.cursor`) enable incremental since-last-post
  polling. Recurring operations use new hourly `operationId`s and therefore new
  approval scopes. The first-scan **Worker queue consumer** authenticates an
  HMAC-SHA-256 envelope containing `{ agentId, scan, signature }`, verifies
  `agentId === scan.workspaceId`, then invokes the named collector DO by RPC.
  The signed `operationId` survives Queue retries; poison messages are acked,
  transient RPC failures retried, and completed partial scans acked for durable
  replay. Producers use `signScanQueueMessage`; the integration is inert until
  the Queue/DO bindings and shared secret are approved.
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
3. an approved attempt is synchronously **consumed exactly once**, stamped with
   `${operationId}:attempt:${attempt}` before work starts — overlapping callers
   and crash retries see `consumed` and cannot re-spend;
4. if metered work throws, the used attempt becomes `failed` because provider
  spend may be ambiguous. The next retry gets a linked pending attempt and
  still requires Liam's explicit approval; it never auto-retries spend. A new
  recurring operation starts its own approval scope and resumes the old cursor.

Read-only tools (`list_ranked`, `build_digest`) are `replay: "safe"`.
The scan agent surfaces pending approval ids + estimates instead of retrying.
Spend reporting is estimated successful consumption only, not settled/actual
spend; failed attempts may have unknown provider-side outcomes.

## Scorer and digest handoff

`GtmCollectorAgent` owns collection/checkpoints/cursors. It sends each raw batch
to `FiveSignalScorerAgent.scoreBatch` through a typed DO RPC, addressed by the
same workspace name. Same-operation scorer retries return the original rows;
other operations skip already-current scorer versions. `MorningDigestAgent`
reads the complete ranked set through `FiveSignalScorerAgent.listRanked(null)`,
then applies a start-inclusive/end-exclusive `postedAt` window before its cap.
There is no private/mock digest ranking path.

Drafts remain KB-grounded. Ungrounded drafts are dropped, and links are dropped
by default (raw URLs, Markdown/reference links and HTML anchors); only a draft
whose thread explicitly requested a link may include one. Drafting and delivery
remain future agent work, not autonomous sends.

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
- Queue `vantage-first-scan`, its Worker consumer/producer bindings, and the
  existing-checkpoint `GTM_COLLECTOR` DO binding on that Worker. The Worker
  entrypoint needs explicit wiring; no DO is a direct queue consumer.
- `VANTAGE_QUEUE_SHARED_SECRET` for the queue envelope HMAC (proposed, not
  created or set). No provider credential is added; collectors continue to use
  Slice 10's already-listed `FIRECRAWL_API_KEY` et al. only after approval.
- Cron triggers: hourly collector, per-customer morning digest (not enabled).
- Planned (named, not built): the remaining ADR roster in lib/agents/roster.ts.
- Deferred outside this slice: session-authenticated approval routes/UI and
  settled provider-spend reconciliation. Neither is claimed implemented.
