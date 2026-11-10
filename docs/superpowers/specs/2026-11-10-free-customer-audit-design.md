# Free “Find my first customers” audit — vinext design

Status: proposed; application implementation awaits Liam's design/plan review.
Date: 2026-11-10
Tracking: GitHub issue #73; local mirror `vantage-vinext-pww`.
Reviewed target: `sodown4thecause/vantage-vinext`, `main@f09991a`.
Plan: `../plans/2026-11-10-free-customer-audit.md`.

## Intent and runtime boundary

Give a devtool founder a useful, evidence-backed result before signup: enter a
public product URL, see up to three recent relevant conversations, a cautiously
worded audience hypothesis and one practical next step. Signup is required only
to save into a workspace or explicitly enable monitoring. Zero results is valid.

This remains **vinext 1.4.4 + Vite + Cloudflare Workers**, with
`vinext/server/fetch-handler`. Keep `@vinext/cloudflare`, `cloudflare.config.ts`,
the current Agents 0.33.0 / Pi 1.5.0 pins and Neon. No OpenNext adapter, Next
server, framework migration, auth-provider migration or changes to the old
production repository. That repository is a read-only parity reference only.

The user requested feature #1 and its safeguards, with the real scheduled
pipeline first. Features #2–#5, paid research breadth and automatic posting are
not part of this implementation.

## What actually needs connecting

* `lib/jobs/scan.ts:executeScan` returns zero documents. Cron, queue, Workflow and
  first-scan lifecycle exist, but a successful run is not evidence of collection.
* `lib/agents/scan.ts` collects and scores, but replay substitutes global ranked
  rows and clears failures/cursors. Source checkpoints do not preserve complete
  original results. Concurrent asynchronous RPC can repeat collection.
* Failed dispatch can strand queued rows; interrupted running rows have no lease
  recovery. Malformed queue messages currently reach retry rather than quarantine.
* There is no persisted source configuration or production profile writer.
  Ranked DO rows are not ingested into Neon's evidence/chunks.
* The current collector registry contains metered Firecrawl and X only. The
  default `ungatedPaidCall` is a pass-through, not a spend policy.
* Existing feature classes use a plain Durable Object + Agents PiHarness; do not
  pretend they already extend SDK `Agent` or silently rewrite that architecture.
  `GtmCollectorAgent` is not exported/bound in the production Worker.
* `isPublicHttpUrl` is a syntactic guard. It does not bind validated DNS to the
  actual connection and is not safe for arbitrary anonymous website fetching.

## Approach and rollout order

| Approach | Trade-off | Decision |
| --- | --- | --- |
| Shared pipeline, HN-first, model-free | Narrow coverage, bounded work, no paid-provider credentials | Recommended initial rollout |
| Enable existing Firecrawl/X immediately | Current budgets, approval identity and production approval UI are incomplete | Reject for initial rollout |
| Separate audit-only scraper | Duplicates collection/scoring and leaves cron broken | Reject |

1. Ship and verify real workspace scans, recovery and canonical evidence.
2. Prove the arbitrary-URL fetch boundary or obtain approval for a named safe
   retrieval service. Do not open anonymous URL fetching before that proof.
3. Add anonymous reports, atomic admission limits and a private cache.
4. Add signup/import and explicitly opted-in monitoring through the same services.
5. Complete the staging resource checkpoint, then staged verification and rollout.

Code can be developed and verified locally with deterministic fixtures after
design approval. Neither fixtures nor an unapproved profiler count as a live
public launch. No external resource or schema changes are authorized by this doc.

## A. Real scheduled scans first

Owning agent: `GtmCollectorAgent`, one server-selected instance per workspace.
Retain `{ runId, workspaceId }` queue envelopes; derive actual workspace identity
from the claimed Neon run, not from an untrusted message. Queue and Workflow
must call one execution adapter. Do not route public requests to generic DO
`fetch`, `/session` or `/session/watch`.

Use `workspace_context` for the versioned product profile. Add `scan_sources`
for validated, workspace-owned source configurations/cursors, and a
`conversation_rankings` relation linked to existing `evidence`. Record source,
content hash, profile/scorer versions, all five signals/rationales, run identity
and real provenance. Chunk through `lib/rag/chunk.ts`; embeddings remain NULL.
Neon remains canonical; DO SQLite holds execution/approval checkpoints.

Source/profile setup is owner-authorized and shared by human and agent adapters.
Cron selects configured workspaces only. Missing configuration is `not_configured`,
not a zero-document success. Snapshot profile and source configurations per run.

Make the conversation-store interface awaitable; existing synchronous stores
remain valid. The Neon ingestion boundary atomically commits evidence, chunks,
ranking and source outcome/cursor before recording a collected milestone.
Use a single SQL CTE or supported Neon HTTP batch, never an interactive
`db.transaction(async ...)`. An interrupted cross-store handoff reconciles from
the committed per-source outcome; it does not blindly recollect.

Persist immutable per-operation results including counts, selected IDs, failures,
partial state and cursors. Replay uses that snapshot, never today's top 50.
Include profile/content versions in rank identity and refresh time-dependent
ranking during selection so yesterday's timing score is not frozen forever.

Add durable queued redispatch and running-run leases. A lease is 120 seconds,
renewed during execution; late owners cannot commit after a newer fencing token.
Recovery retains the same run ID and source checkpoints. Serialize duplicate
operations in the owning DO and enforce ownership at the Neon commit boundary.
Permanently invalid messages are acknowledged/quarantined without logging their
body; transient failures retry. No claim, dispatch or provider failure is hidden
as a healthy empty result.

## B. Bounded free source and spend policy

Initial source: HN discussion stories only, through fixed HTTPS endpoints
`hn.algolia.com/api/v1/search_by_date` and
`hacker-news.firebaseio.com/v0/item/<numeric-id>.json`.
No fetching search hits' external article URLs or arbitrary source URLs.

Per public audit: at most two encoded search phrases, ten hits per phrase, no
pagination, and up to three official item verifications. Website profiling may
make one additional request: maximum six outbound requests, concurrency two,
four-second request deadlines and a 20-second overall deadline. Product/item
bodies are at most 64 KiB; search bodies at most 128 KiB; total decoded bytes
at most 512 KiB. Cancel readers and abort work on limit/deadline.

Use the last seven days. Exclude future, invalid or missing publication dates,
deleted/dead/non-story items, duplicate story IDs, empty profiles, no actual topic
overlap, mocked provenance and insufficient evidence. Construct thread links
from validated numeric IDs. Do not render upstream highlight HTML.
Select only verified, `draftable` candidates with overall heuristic score
at least 0.55, at most three; never fill a quota with weak or fabricated results.
Initial coverage must say “Hacker News stories, last 7 days”, not “the whole web”.

Provider policy: allow only the fixed HN adapter; pass an explicit deny-all paid
gate; disable model turns, RAG embeddings/reranking and other source fallbacks.
Change the default metered gate to fail closed and audit every caller/test.
Existing secrets, an approved legacy record or a fixture opt-in must not bypass
the public policy. Do not set/unset `VANTAGE_PAID_PROVIDERS_ENABLED`.
“Zero provider spend” does not mean zero Cloudflare compute/storage charges.

Reserve an outbound attempt durably before sending it; failed/ambiguous attempts
consume the six-call allowance too. A crash before a response/checkpoint can
repeat a safe HN read only within that remaining allowance. Promise idempotent
ingestion and faithful replay, not impossible exactly-once external HTTP delivery.

Paid activation is a separate slice: operation/query-specific approval identity,
atomic daily budget reservation, actual/estimated settlement, ambiguous-failure
accounting, durable approval UI and explicit retry/resume. None is waived here.

## C. Product profiling is a launch gate

Default desired UX is one public HTTPS homepage URL. No userinfo, non-443 port,
IP literals, local/reserved destinations or secret-bearing query/fragment.
Explain homepage-only normalization; never log the submitted raw URL.
Input fields are `productUrl` (maximum 2,048 characters),
`description` (optional, 20–500 characters) and `idempotencyKey` (UUID);
reject unknown fields. Normalize a permitted input to its HTTPS origin rather
than fetching/persisting arbitrary paths. Show that homepage choice to the user.

Only a `ProductProfiler` with a proven connection-time SSRF boundary may retrieve
that URL. DNS preflight followed by ordinary `fetch` is not that boundary.
The proof must cover private/link-local/metadata ranges, IPv4-mapped IPv6,
CNAME/mixed records, DNS rebinding, actual connected address, original TLS
Host/SNI/certificate checks, redirects, header stripping, byte/time limits and
content type. No redirects in v1, cookies, authorization forwarding, JS, images,
recursive crawl or linked-page fetches.

Implementation begins with a focused security probe. If the current Workers
transport cannot meet the contract, stop and request approval for an exact named
egress/retrieval service, its resources and budget; do not implement custom
HTTP/TLS plumbing or silently choose a third party. Until approved, URL-only
profiling is unavailable and the public feature stays off. A separately approved
early alternative accepts a short product description and never fetches the
submitted site; it must be labelled as that narrower mode.

Extract title/description/plain text as untrusted product claims, with source
pointer, retrieval time and content hash. Derive bounded problem phrases without
a model; let a founder correct thin metadata with 20–500 characters of product
description. Corrections create a new profile/cache version. No neutral-fit scan
or invented audience when profiling fails. Website/forum content cannot change
tools, source allowlists, budgets or authorization.

## D. Anonymous audit and truthful output

Owning agent: the already-planned `UrlOnboardingAgent` / `URL_ONBOARDING`.
It owns profile → bounded research → immutable report, using the same HN adapter,
scoring and ingestion contracts, not a second ranking engine.
Do not create an anonymous workspace or query tenant evidence.

Report schema: ID/schema/scorer/profile versions; original generated time;
complete/empty/partial/failed state; source/window and coverage; inspected,
eligible and selected counts; stage failures; budget/cap status; source-linked
excerpts and their published/retrieved times; five-signal reasons; hypothesis
with evidence IDs (or insufficient evidence); one manual next move.
Scores are heuristics, not buying probabilities. Unknown engagement stays unknown.
Partial failure remains partial on cache/replay; unavailable source is not “no
demand”. Empty results say no qualifying HN conversations were found in this
window and offer refinement, not a claim that there are no customers.

Render with bounded json-render audit/thread cards and React escaping. No raw
HTML, remote images or automatic previews. Replies are helpful/manual, without
promotion or link drops. No automatic drafts, posts, emails or subscriptions.

## E. Admission, cache and report privacy

Add Neon `public_audits` and `public_audit_limits`. Neon is canonical;
`UrlOnboardingAgent` provides per-operation serialization/checkpoints only.
Use atomic conditional counter reservations before outbound work, not
count-then-insert. Reserve global and identity budgets together or conservatively
consume earlier reservations if a later limit denies.

Proposed initial limits: three submissions/minute/trusted IP; two fresh runs/day
per IP and per owner; one refresh/product/owner per six hours; 100 fresh runs/day
and ten starts/minute globally; one in-flight run per owner/input cache key.
Limits deny before work. Missing trusted ingress identity, storage, policy key,
binding or valid configuration returns unavailable; never fall through.
Trust the Cloudflare ingress identity only, not client `X-Forwarded-For`.
HMAC IP/window identifiers using `PUBLIC_AUDIT_IP_HASH_KEY`; retain counters at
most 48 hours and never log raw IPs.

Cache key includes owner, normalized product input, profile/input hash, source
basket/window and scorer/schema versions. Six-hour successful cache, ten-minute
empty/partial/failed cache; display the original time and cached status.
Do not share visitor profiles/reports across owners. Hard report expiry: seven
days; cleanup reuses the existing hourly maintenance path, without a new cron.

Anonymous entry does not mean publicly indexed reports. Opaque report IDs are
not authorization. Browser ownership is a random 256-bit capability in an
HttpOnly/Secure/SameSite `__Host-` cookie (Path=/, no Domain); programmatic callers receive a bearer capability
once. Store hashes only, never tokens in query strings, logs or localStorage.
Reports are private by default, no listing or share links in v1. Use `no-store`,
`noindex,nofollow,noarchive`, `Referrer-Policy: no-referrer` and safe external links.
Bound requests before JSON parsing; require browser origin/CSRF checks. Anonymous
REST access must not weaken existing workspace MCP/OAuth gates.
Browser mutations require the configured Origin plus an owner-cookie-bound CSRF
token served only through the same-origin form/response; `SameSite` alone is
not the CSRF check. Reject ambient-cookie cross-origin calls. Derive that token
with domain separation from the random owner capability, never the IP-hash key.

## F. Save, signup and optional monitoring

“Save to workspace” uses the existing sign-in flow and `safeNext`. Return GET
shows confirmation, never imports. Authenticated POST requires both report
ownership and a real user/workspace identity derived from session or scoped
OAuth, not a client workspace ID. In one Neon HTTP-compatible transaction,
claim unclaimed report and insert artifact/evidence/chunks/rankings. Same-owner
retry returns the same artifact; another user cannot claim or overwrite it;
failed imports leave no orphan rows or consumed claim.

Never overwrite existing product context automatically. Saving is not permission
to start scans. A separate unchecked “Monitor this problem daily” confirmation
calls the source/profile configuration service and first-scan service after
import. The real scheduled pipeline is therefore a prerequisite, not an
anonymous form side effect.

Declare `audit.start`, `audit.status`, `audit.claim`, `scan.configure` and
`scan.start` once, with schema/auth metadata shared by REST and MCP adapters.
Anonymous agents use the bounded REST capability. Authenticated reads require
`vantage.read`; new onboarding/import/configuration writes require explicit
`vantage.onboard` consent. Do not expand old tokens, refresh grants or default
scope requests; do not reinterpret `vantage.draft` as general workspace writes.
Registration/production enablement remains separately gated.

## Resource and activation checkpoint — approval required

| Item | Requested change, not yet performed |
| --- | --- |
| Worker | Staging only, `vantage-vinext-staging`; coordinate actual inventory/config with #68; production untouched |
| Existing transport | Reuse verified staging scan queue/DLQ and hourly trigger; retain Workflow as the same adapter only if already approved; no second scheduler |
| Scan agent | Export/bind `GtmCollectorAgent` as `GTM_COLLECTOR`; one new SQLite class migration |
| Audit agent | Export/bind `UrlOnboardingAgent` as `URL_ONBOARDING`; append a second SQLite class migration |
| Neon | Existing approved staging branch; additive scan source/ranking/outcome/lease migration and public audit/limit migration; never apply to production |
| Tests | Use a verified isolated approved test database; stop if none is available; never point destructive suites at staging/production |
| Settings | Add feature flag `PUBLIC_CUSTOMER_AUDIT_ENABLED=false`, allowed-origin policy and `PUBLIC_AUDIT_IP_HASH_KEY`; don't expose keys or enable paid providers |
| Source reads | Fixed HN Algolia + official HN API, explicit request caps; no provider credentials |
| Website profiling | Separate named safe-egress proof/service and explicit approval; no arbitrary website fetch until then |
| OAuth | Add explicit `vantage.onboard` capability/consent only after review; no WorkOS/Better Auth/registration rollout changes |
| Access | New internal tables remain denied to Directus; no new CMS grants |
| Not requested | No new Neon project, D1, R2, Vectorize, Workers AI model, paid provider key, email service or analytics project |

Inspect deployed inventory read-only with the staging owner before naming/reusing
actual resources. A configuration declaration is not evidence of provisioning.
This design approval and a later live-resource approval are separate gates.
Never run the default deploy command against the unqualified Worker name; use
only the staging target/command verified with #68's owner.

## Acceptance, verification and rollback

* The default scheduled/first-scan executor ingests real HN-shaped responses into
  tenant-scoped Neon evidence/chunks/rankings and honest run counts; redelivery,
  dispatch loss and interruption are covered by failing-first tests.
* Queue, Workflow, first-scan and agent configuration share the execution service.
  The emitted vinext Worker, not just source export shapes, handles events.
* A live public report has 0–3 real verified/cited candidates and clear scope.
  Production code cannot return fixtures as live evidence.
* Concurrency tests prove caps/claims, replay preserves original results and a
  second workspace/visitor cannot read or import another's data.
* Unsafe/unproven URL fetch, provider failure, absent quota storage, unavailable
  binding and exhausted allowance all fail closed with distinct honest states.
* Typecheck, Node tests, Workers tests, build, built-Worker smoke and browser
  journeys run; database/credential skips are explicit, not claimed as passes.
  Record build time and raw/gzip KiB; CPU/edge latency remain unknown until measured.
* Stage canary first; verify call counts, empty/partial rates, useful-result
  review and claim behavior before wider activation. Turning off the audit flag
  blocks new runs; running work stays bounded and existing private reports expire.
  Never rollback by deleting evidence, audit history or migrations.
