# Free “Find my first customers” Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> `superpowers:subagent-driven-development` or `superpowers:executing-plans` to
> implement this plan task-by-task after the design/plan approval gate.
> Steps use checkbox syntax for tracking.

**Goal:** Connect real scheduled scans, then give anonymous founders a capped,
private, evidence-backed audit they can explicitly save and monitor.

**Architecture:** Stay on vinext/Vite/Workers. `GtmCollectorAgent` owns durable
workspace collection; `UrlOnboardingAgent` owns anonymous profiling/report runs.
They reuse one HN adapter, scorer and Neon ingestion boundary, with Neon canonical
and Durable Objects limited to execution/approval coordination.

**Tech Stack:** vinext 1.4.4, `@vinext/cloudflare` 1.3.3, existing Agents 0.33.0 /
Pi 1.5.0, TypeScript, Drizzle/Neon HTTP, Vitest/workerd, Playwright, json-render.

**Spec:** `../specs/2026-11-10-free-customer-audit-design.md`.

## Global constraints

* Status: proposed. No application code yet. Liam reviews spec/plan before
  execution; infrastructure/schema/secret/paid activation has its own checkpoint.
* Only `sodown4thecause/vantage-vinext`; keep `vinext/server/fetch-handler`.
  No OpenNext adapter, runtime migration or changes to the old production repo.
* No new dependencies by default, no paid-provider/model/email/publishing calls.
* HN stories only, seven-day window, two searches × ten hits, at most three
  official item checks, at most three eligible results; heuristic threshold 0.55.
* Maximum six outbound calls including one safe profile request, concurrency two,
  4-second request / 20-second total deadlines and 512 KiB total decoded bytes.
* No anonymous tenant workspace, generic DO routing or tenant evidence retrieval.
* Neon HTTP uses atomic CTEs/batches, not interactive transactions.
* Each implementation slice gets its own GitHub issue/worktree/branch/draft PR.
  Coordinate `cloudflare.config.ts` with staging owner #68; do not edit their tree.
* Each code-changing task starts with the named failing check, observes failure,
  adds minimum code, reruns to green and commits. Each checkbox below is a 2–5
  minute action; task groups are independently reviewable deliverables.

## Review focus

1. A process dies after a commit but before an acknowledgment: resume exactly
   that run/outcome, never today's global results or a second provider attempt.
2. Hostname passes syntax checks but connects privately after DNS changes:
   prove connection-time denial or leave arbitrary URL profiling unavailable.
3. Concurrent tabs/visitors race limits or claims: atomic caps, immutable
   results, correct owner and one import; cache is not authorization.
4. “No results” masks an upstream outage/stale metadata: distinct empty, partial,
   failed and unconfigured states with original timestamps and honest coverage.
5. Existing environment secrets/old OAuth grants accidentally enable paid calls,
   fixtures, AI or writes: deny by policy and require explicit new consent.

## File responsibilities

| Files | Responsibility |
| --- | --- |
| Existing `lib/jobs/scan.ts`, new `lib/jobs/execute-scan.ts`, existing `lib/jobs/scan-workflow.ts`, `worker/index.ts` | Shared execution adapter, dispatch/recovery, event wiring |
| New `lib/scan/config.ts`, `lib/scan/ingest.ts`, `lib/agents/neon-conversation-store.ts` | Owner-authorized source/profile setup and atomic canonical persistence |
| Existing `lib/agents/{scan,store,types,gtm-collector}.ts` | Faithful per-operation results, source outcomes, async persistence and RPC isolation |
| New `lib/collectors/hn.ts`, existing registry/types | Bounded fixed-origin live source |
| Existing `lib/db/schema.ts`, new numbered Drizzle migrations/meta | Additive configuration/ranking/checkpoint/lease/audit storage |
| New `lib/public-audit/{types,policy,profile,run,store,limits,claim,capabilities}.ts` | Bounded report, ownership, quotas, cache and import |
| New `lib/http/product-fetch.ts` | Approved profiling boundary only; no unsafe default |
| New `lib/agents/url-onboarding.ts`, existing roster/registry | Owning audit agent, no model/network-capability escalation |
| New audit REST routes/pages, existing home/UI catalog/renderer | Accessible anonymous entry, private result and claim confirmation |
| Existing MCP/scope/skill/analytics/content-plane tests | Channel parity, explicit consent, privacy and denied table grants |

## Slice A — real scheduled pipeline (must ship before the public audit)

### Task 1: Pin the stub, recovery and replay failures

**Files:** `test/scan-jobs.test.ts`, `test/agent-scan.test.ts`,
`test/scan-worker-config.test.ts`.

- [ ] Add failing tests: default execution reaches collection/Neon rather than
  returning zeros; failed dispatch redelivers the same run; expired running lease
  resumes; partial replay retains original IDs/counts/failures/cursors.
- [ ] Run `pnpm exec vitest run test/scan-jobs.test.ts test/agent-scan.test.ts
  test/scan-worker-config.test.ts`; show actual failure. DB skips are blockers
  for pipeline verification, not successful reproductions.
- [ ] Commit regression checks separately; do not weaken existing route pins.

### Task 2: Add profile/source and recovery storage

**Files:** `lib/db/schema.ts`, `drizzle/0003_scan_pipeline.sql`, matching
`drizzle/meta/*`, new `lib/scan/config.ts`, `test/scan-config.test.ts`,
existing `test/00-db-migration.test.ts`.

**Interfaces:** `loadScanConfiguration(workspaceId: string)` returns a versioned
`ProductProfile` and validated `ScanSource[]`; `configureScan(actor, input)` is
owner-authorized. Add run snapshot, source outcomes and fencing/lease fields.

- [ ] Write/run failing tests for missing config, foreign sources/profile,
  invalid source names/config, atomic active-run uniqueness and migration safety.
- [ ] Extend `workspace_context`; add `scan_sources`, `conversation_rankings`
  and durable per-run/source outcome storage. Allocate the next migration numbers
  after rebasing; preserve applied migrations and existing rows.
- [ ] Implement configuration validation and immutable run configuration snapshots.
- [ ] Rerun the named tests against an approved isolated DB, then commit.

### Task 3: Add the bounded HN collector

**Files:** new `lib/collectors/hn.ts`, `test/hn-collector.test.ts`, existing
`lib/collectors/{registry,types,provenance}.ts`.

**Interface:** implement the existing `Collector` contract as collector `hn`;
config contains validated query phrases, never arbitrary endpoints.

- [ ] Write/run failing tests for encoded queries, fixed hosts/paths, request/
  byte/time limits, numeric IDs, deleted/dead stories and real provenance.
- [ ] Implement fixed HN search/item reads, canonical discussion URLs, source
  timestamps and bounded errors/cursors. No external article fetch or pagination.
- [ ] Assert stale/future/undated items, fixtures and duplicate roots cannot
  become public candidates; private URLs/injected queries cannot change endpoints.
- [ ] Run `pnpm exec vitest run test/hn-collector.test.ts` and registry regression
  tests, then commit.

### Task 4: Make all metered defaults deny

**Files:** `lib/providers/paid-call.ts`, every caller found by
`rg 'ungatedPaidCall|PaidCallGate|gate:' lib test`, new
`test/scan-provider-policy.test.ts`, existing provider/approval tests.

**Interface:** the scheduled/public policy supplies an explicit deny-all
`PaidCallGate`; an omitted gate must not execute metered work.

- [ ] Write/run failing spies proving zero Firecrawl/X/model work when secrets,
  fixture flags or legacy approved records are present.
- [ ] Change the shared metered default to deny; update intentional adapter tests
  to inject a fake permissive gate explicitly. No hidden opt-in or flag mutation.
- [ ] Rerun provider, collector and approval tests and commit. Do not “fix” this
  by treating positive-price Scavio calls as free.

### Task 5: Persist immutable run/source outcomes

**Files:** `lib/agents/{types,store,scan,gtm-collector}.ts`,
`test/agent-scan.test.ts`, new `test/workers/gtm-collector.test.ts`,
`test/workers/entry.ts`, `vitest.workers.config.ts`.

**Interface:** completed `runScan(request)` replays its exact original
`ScanResult`, with only `replayed` changing. Source outcomes identify the
committed batch/cursor and configuration/content/profile versions.

- [ ] Write/run red tests for partial replay after other runs, crash before/after
  source commit, two concurrent same-operation RPCs and foreign workspace IDs.
- [ ] Add durable complete outcomes, exact replay and duplicate-operation
  serialization; verify agent instance identity equals requested workspace.
- [ ] Await the conversation-store seam while retaining synchronous memory/SQLite
  implementations; reconcile committed source outcomes before skipping a source.
- [ ] Run Node and workerd collector tests, including eviction/reconnect, and commit.

### Task 6: Ingest canonical evidence atomically

**Files:** new `lib/scan/ingest.ts`, `lib/agents/neon-conversation-store.ts`,
`test/scan-ingest.test.ts`; existing `lib/rag/chunk.ts`.

**Interface:** `commitSourceOutcome(input)` atomically inserts/upserts tenant
evidence, NULL-vector chunks, five-signal ranking, source outcome/cursor and
validates the active fencing token. An ambiguous retry returns committed IDs.

- [ ] Write/run failing DB tests for duplicate content, changed profile/content,
  foreign tenant, transaction failure and stale fencing token.
- [ ] Implement one Neon HTTP-compatible atomic commit, content hashes and
  source/ranking provenance; do not introduce a second evidence subsystem.
- [ ] Confirm a crash on either side of the DO/Neon handoff loses no evidence or
  cursor and never marks uncommitted work collected.
- [ ] Run ingestion and lexical-retrieval regressions, then commit.

### Task 7: Connect queue, Workflow and first scan

**Files:** new `lib/jobs/execute-scan.ts`, existing `lib/jobs/scan.ts`,
`lib/jobs/scan-workflow.ts`, `lib/scan/neon-repository.ts`, `worker/index.ts`,
`test/scan-jobs.test.ts`, `test/first-scan-route.test.ts`.

**Interface:** `executeScan(job, runtime)` loads claimed configuration, invokes
workspace-selected `GtmCollectorAgent`, commits/reconciles and returns honest
operation-specific `ScanExecution`; all transports call this adapter.

- [ ] Add/run red integration tests using real DB persistence and fixture HTTP
  responses: one queued run produces evidence/chunks/rankings and correct counts.
- [ ] Replace the default zero-document executor, pass actual runtime bindings
  through queue/Workflow and preserve the pinned first-scan HTTP contract.
- [ ] Implement queued redispatch, 120-second renewable fenced leases and
  same-run recovery; distinguish terminal invalid input from transient retry.
- [ ] Verify duplicate delivery performs no duplicate collection/ingestion,
  missing configuration is explicit and malformed messages ack/quarantine.
- [ ] Run affected Node/workerd tests and commit.

### Task 8: Bind only the collector needed for this slice

**Files:** `worker/index.ts`, `cloudflare.config.ts`, test Workers entry/config,
new `test/workers/scan-events.test.ts`, `docs/parity.md`.

- [ ] Write/run failing tests against the emitted vinext Worker showing actual
  scheduled/queue dispatch to the same collector execution service.
- [ ] Prepare the `GTM_COLLECTOR` class export/binding and append-only SQLite
  migration after the resource checkpoint; preserve vinext fetch handling.
  Do not provision every roster class or add a second active scheduler.
- [ ] Inventory staging with #68's owner before external changes. Apply only
  separately approved resources/schema to staging; otherwise leave this gate open.
- [ ] Run typecheck, Node/workerd tests, build and built-Worker smoke. Record
  measured bundle/build results; deploy/latency remain unknown until authorized.
- [ ] Open a draft slice PR; obtain review/green CI before integration.

## Slice B — secure profiling gate (before anonymous URL research)

### Task 9: Prove the product-fetch boundary

**Files:** new `test/product-fetch-security.test.ts`,
`lib/http/product-fetch.ts`, design appendix recording actual probe evidence.

**Interface:** `profileProduct(input, profiler)` requires an explicitly supplied
safe `ProductProfiler`; absent/unproven transport returns `profile_unavailable`.

- [ ] Build the failing adversarial check for actual connected-address pinning:
  mixed/private DNS, CNAME, rebinding, IPv4-mapped IPv6, metadata, invalid TLS,
  redirect, credential forwarding, slow body and oversized content.
- [ ] Probe the configured Workers transport without third-party credentials or
  paid calls. A mocked DNS-preflight unit test alone is not a security proof.
- [ ] If unsupported, stop and ask approval for an exact named retrieval/egress
  service and budget. Do not add ordinary arbitrary-URL `fetch` as a shortcut.
- [ ] Alternatively obtain explicit approval for description-input/no-site-fetch
  mode; record that product scope change before implementation.
- [ ] Commit only the proven boundary and its tests; leave public feature off
  while this gate is unsatisfied.

## Slice C — anonymous bounded audit

### Task 10: Validate profile, report and selection contracts

**Files:** new `lib/public-audit/{types,policy,profile,run}.ts`,
`test/public-audit-run.test.ts`, existing `lib/scoring/five-signals.ts`.

**Interfaces:** `runPublicAudit(input, deps): Promise<AuditReport>`; schema
defines complete/empty/partial/failed, source stages, immutable timestamps and
evidence-linked hypothesis/next action. Profiler comes from Task 9.

- [ ] Write/run failing 0/1/3-result tests, thin profile, unsupported claims,
  stale/future/missing dates, fixture provenance and paid/AI-call spies.
- [ ] Implement shared HN/scoring reuse, strict overlap/draftability/0.55 filter,
  item verification, budgets, original timestamps and honest coverage/failure.
- [ ] Assert hypothesis citations are a subset of report evidence IDs, unknown
  metrics remain unknown and no candidate is added just to reach three.
- [ ] Run public-audit and scorer tests; commit.

### Task 11: Persist private reports and enforce atomic admission

**Files:** new `lib/public-audit/{store,limits}.ts`,
`test/public-audit-store.test.ts`, `test/public-audit-limits.test.ts`,
`lib/db/schema.ts`, `drizzle/0004_public_audits.sql`, matching meta files,
`test/content-plane.allowlist.test.ts`.

**Interfaces:** `reserveAudit(input): Promise<Admission>` returns admitted,
cached, rate-limited, budget-exhausted or unavailable; `loadOwnedAudit` requires
the matching owner capability. All reservation decisions precede outbound I/O.

- [ ] Write/run concurrent real-DB checks for per-IP/owner/global limits, cache
  singleflight, missing trusted identity, forged XFF and foreign-owner access.
- [ ] Add `public_audits` / `public_audit_limits`; implement atomic counters and
  report leases, owner-scoped versioned cache and hash-only capability storage.
- [ ] Enforce spec limits, six-hour success/ten-minute other cache, seven-day
  report expiry and 48-hour counter expiry. Cache hits retain original status/time.
- [ ] Verify new tables remain outside Directus grants. Add bounded expiry cleanup
  to existing hourly maintenance only; no new cron.
- [ ] Run DB isolation/race/expiry tests and commit; do not apply external schema
  without the named migration checkpoint.

### Task 12: Add the owning URL onboarding agent

**Files:** new `lib/agents/url-onboarding.ts`,
`test/workers/url-onboarding.test.ts`, existing roster/registry and Worker test
bindings; staging export/config only after checkpoint.

- [ ] Write/run failing workerd tests for concurrent start, eviction, immutable
  replay, ownership and zero model/paid calls.
- [ ] Implement `UrlOnboardingAgent` over the report/admission core with
  server-derived instance/operation names and bounded durable checkpoints.
- [ ] Never route generic DO HTTP/session endpoints or accept an instance name
  from callers. Add only `URL_ONBOARDING` with its own new migration tag.
- [ ] Run Workers lane plus roster/registry tests and commit.

### Task 13: Expose safe REST and private reports

**Files:** new `app/api/audits/route.ts`,
`app/api/audits/[id]/route.ts`, `app/audit/page.tsx`,
`app/audit/[id]/page.tsx`, client form component, new
`lib/public-audit/capabilities.ts`, `test/public-audit-routes.test.ts`.

**Interfaces:** `POST /api/audits` creates/adopts a private run; `GET
/api/audits/:id` checks the browser or bearer owner capability; all use the
declared `audit.start` / `audit.status` handlers.

- [ ] Write/run red tests for 4 KiB request-body limit before JSON parsing,
  unknown keys, browser CSRF/origin, bearer ownership, guessed IDs, expired
  reports, caps and missing policy/binding/storage.
- [ ] Implement 256-bit owner tokens, hash-only persistence, secure HttpOnly
  cookie or one-time programmatic bearer response, private no-store/noindex/
  no-referrer responses and generic unauthorized/not-found behavior.
- [ ] Return distinct accepted/cached, rate-limited, budget-exhausted,
  profile-unavailable and provider-error states; no progress invention.
- [ ] Run routes/public-page tests and commit. Feature defaults off.

### Task 14: Render and invite without gating the useful result

**Files:** existing `app/page.tsx`, `lib/ui/catalog.ts`, workspace/MCP renderer
`lib/ui/registry.tsx`, `components/spec-view.tsx`, `lib/agent/mcp/apps.ts`,
new `components/customer-audit-report.tsx`, `test/public-audit-ui.test.ts`,
existing `test/json-render-catalog.test.ts`, `test/spec-view.test.ts`.

- [ ] Write/run red tests for accessible URL/description correction, keyboard
  operation, pending/error/empty/partial/cached states and source/time labels.
- [ ] Add bounded read-only Audit/Thread cards generated from the validated
  report; share schemas across web/MCP, React escape all text, no HTML/previews.
- [ ] Add “Find my first customers” CTA and show useful results before signup;
  label HN-only scope and heuristic scores, with optional “Save to workspace”.
- [ ] Assert no misleading “three customers found”, fabricated evidence,
  auto-post action or signup wall; rerun UI/catalog/MCP App tests and commit.

## Slice D — save and agent parity

### Task 15: Make claim/import atomic and explicit

**Files:** new `lib/public-audit/claim.ts`,
`app/api/audits/[id]/claim/route.ts`, `app/audit/[id]/save/page.tsx`,
`test/public-audit-claim.test.ts`; existing safe-next/artifact/ingestion services.

**Interface:** `claimAudit(actor, auditId, ownerCapability)` derives workspace
from the authenticated actor and returns the same saved artifact on replay.

- [ ] Write/run failing tests for two racing claims, session+owner requirement,
  forged workspace, rollback/orphans, expiry, different user and GET side effects.
- [ ] Implement sign-in safe-return and POST confirmation; atomically claim and
  copy report/evidence/chunks/rankings into the authenticated workspace.
- [ ] Preserve existing workspace profile and scan schedule by default. Optional
  unchecked monitoring confirmation separately calls configuration/start services.
- [ ] Run DB/auth/workspace/artifact/RAG regressions and commit.

### Task 16: Use the same capabilities for agents

**Files:** existing `lib/agent/{config,oauth/flow}.ts`,
`app/oauth/register/route.ts`, `lib/agent/oauth/metadata.ts`,
`lib/agent/mcp/tools.ts`, `lib/public-audit/capabilities.ts`,
`skills/vantage/SKILL.md`, new `test/public-audit-capabilities.test.ts`,
existing OAuth/MCP tests, new
`app/api/workspace/scan-config/route.ts`, existing
`app/api/workspace/first-scan/route.ts`.

- [ ] Write/run failing parity/authorization tests for the five declared
  operations, foreign workspace, read-only import denial and old refresh grants.
- [ ] Add explicit `vantage.onboard` consent for onboarding/import/config writes;
  retain old default read/draft scope selection in both registration and consent,
  and preserve existing access/refresh token scopes. Add the new supported scope
  to discovery without making it a default grant.
- [ ] Adapt REST/MCP to the same core; anonymous agents use owned REST capability,
  not anonymous workspace MCP. Do not enable production registration.
- [ ] Document exact API/tool schemas and scope; run OAuth/MCP/parity tests and commit.

## Slice E — verification and staged activation

### Task 17: Pin privacy, rollout and recovery behavior

**Files:** `lib/analytics/events.ts`, `test/analytics.events.test.ts`,
new audit fixtures under `test/fixtures/`, `docs/parity.md`, slice issue/PR.

- [ ] Write/run red checks that logs/events exclude IPs, product URLs/text,
  evidence and capabilities; fixture data is impossible in live public results.
- [ ] Capture only request/stage/status/counter aggregates; keep replay off on
  private reports. Add feature kill-switch and admission-disabled assertions.
- [ ] Record resource inventory/approval and profiling proof, source/budget policy,
  migration target and rollback steps. Block launch if any is absent.
- [ ] Rerun all affected tests and commit.

### Task 18: Exercise the complete built vinext Worker

**Files:** new `e2e/customer-audit.spec.ts`, existing parity smoke fixtures/tests
only through their owning reviewer; `docs/parity.md`.

- [ ] Add failing browser journeys: anonymous audit → reload own report →
  safe signin return → explicit save → optional monitor; keyboard/error/empty/
  partial/expired cases. No email delivery or paid calls in the automated suite.
- [ ] Use controlled local HTTP/DB fixtures and actual workerd agents; test
  default-off public behavior and true scheduled ingestion, not fake UI data.
- [ ] Run `pnpm typecheck`, `pnpm test`, `pnpm test:workers`,
  `pnpm build`, `pnpm test:smoke`, `pnpm test:e2e`.
- [ ] Show actual outputs/skips and measure build time/raw+gzip KiB; edge CPU/
  p50/p95 stay `unknown` without an authorized deployed measurement.
- [ ] Complete staging-only checkpoint with #68's owner, canary under approved
  caps, review actual HN result usefulness/coverage and then request activation.
  No production deploy or bypassing missing review gates.

## Execution handoff and stop conditions

Recommended execution method after review: independent subagents for bounded
tests/security review; sequential integration for schema, scan core and Worker
config. Do not launch parallel edits to the same files or another agent's tree.

Stop if plan/design is unapproved, test database is unverified, source/profile
ownership is ambiguous, safe profiling cannot be proved, a resource/secret/schema
change lacks approval, a check is skipped without reason, or spend cannot be
bounded. Ask about the exact blocker; do not quietly ship a weaker promise.

Close planning issue #73 only after review. Create the scan, profiling, audit and
claim implementation slice issues before their branches; none is “done” because
this plan exists. Final handoff includes PRs, measured checks, remaining gates
and an uncommitted <=10-line `notes/handoff.md`. Production remains untouched.
