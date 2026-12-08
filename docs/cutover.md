# contextfor.dev cutover runbook

**Status: not cleared for production.** [Cutover readiness issue #82](https://github.com/sodown4thecause/vantage-vinext/issues/82). Liam owns the Cloudflare domain/repo switch. This document is a preflight, not permission to deploy.

**Staging provisioning and the smoke run are approved** (Liam, 8 Dec 2026). The smoke run below is executable as written once the staging credentials (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `STAGING_DATABASE_URL`) are injected. Production deploy, DNS, and the switch remain founder-only.

---

## No-go decision sheet (read this first)

**Pinned evidence SHA:** the PR head of `feat/s01-cutover-readiness` at evidence time — recorded in the PR description at open and re-pinned at merge (squash maps the branch head to the merge commit).

**Verdict: NO-GO for the cutover switch.** Staging evidence is not yet produced (smoke run pending credentials; existing-account inventory owned by #84 is not built). Nothing here authorizes the production switch.

| # | Free-pilot gate | Status | Evidence / named gap |
|---|---|---|---|
| 1 | Invite-only access enforced **server-side** | 🟡 amber | Implemented and tested: `lib/auth/invite.ts` + before-hook in `lib/auth/server.ts` + defense-in-depth in `lib/auth/workspace.ts`; unit tests `test/auth-invite.test.ts`, auth-path tests `test/auth-invite-gate.test.ts` (db lane). **Fills green** when smoke step 4 records a 403 for an unallowlisted email on the deployed staging Worker. |
| 2 | Authenticated smoke: signup → workspace → one permitted scan | 🔴 red | Executable runbook in "Staging smoke run" below. Unproved until executed; **fills green** when its evidence table is filled. |
| 3 | Worker config record (names, bindings, env/secret manifest) | 🟢 green | "Staging configuration record" below + `test/staging-target-config.test.ts`; `VANTAGE_CF_TARGET=staging` build verification runs in the CI `check` lane. |
| 4 | Single scheduler owner, idempotent replay, absent-binding behavior | 🟡 amber | Structurally enforced: staging declares no cron trigger and no `SCAN_WORKFLOW` binding (`cloudflare.config.ts`; `assertNoSharedResources`); `claimScanRun` (`lib/jobs/scan.ts:217`) is the idempotency point; dispatch order queue → workflow → none never depends on a binding. **Fills green** when smoke step 6 observes one queue cycle on staging. |
| 5 | Checkout off (free pilot) | 🟢 green | By absence: no Polar code exists in vinext — no checkout/portal/webhook routes; `workspaces.plan` defaults `'free'` (`lib/db/schema.ts:143`). #83 owns the future kill switch; no billing work was done here. |
| 6 | Public entry points match the pinned candidate | 🟡 amber | Route inventory in section 1 is exhaustive against the code. **Fills green** when smoke step 3 walks them against the deployed staging Worker. |
| 7 | OTP delivery on staging without a live email send | 🟢 green | Explicit `VANTAGE_OTP_DELIVERY=log` (`lib/auth/email.ts`); code goes to Worker logs, nothing is emailed, `NODE_ENV` is never consulted (`test/auth-email-delivery.test.ts`). |
| 8 | Existing-account inventory and migration rehearsal | 🔴 red | Owned by [migration #84](https://github.com/sodown4thecause/vantage-vinext/issues/84) (S01c), not this build. Per-table migration state recorded in section 2. |
| 9 | Migrations 0004–0007 approved | 🔴 red | `drizzle/pending/0004_exemplars … 0007_followups` are deliberately unapproved; a fresh staging DB lacks `exemplars`, the 3 learning tables, `workspaceLedger`, `followupWatches`. Approval path in section 2. Smoke scopes itself to the 16 journaled tables. |
| 10 | QA / rollback rehearsal | 🟡 amber | Rollback plan in section 6 is written; rehearsal happens **on staging** during the smoke run. **Fills green** when the rehearsal is recorded there. |

**Gated on Liam (explicit human decisions, never this build):**

- 🔒 Staging provisioning itself — the first `pnpm deploy:staging` run (approval already given; credentials pending injection).
- 🔒 The production cutover switch, its switch window, and any domain/route change.
- 🔒 Approval of migrations 0004–0007 (unblocks ledger/exemplars/follow-ups).
- 🔒 `RESEND_API_KEY` on staging if real OTP email is ever wanted (not needed for this smoke).

---

## Launch modes

Two distinct launches; do not conflate. As of 29 Nov 2026 there are zero subscribers. Only the free pilot is in scope; zero subscribers does not mean zero existing accounts or saved data.

- **Zero-subscriber free pilot (checkout off).** Keep checkout, billing entry points and paid CTAs disabled. Free-pilot sign-off still requires the existing-account/data inventory and migration rehearsal in [migration #84](https://github.com/sodown4thecause/vantage-vinext/issues/84), invite enforcement, authenticated browser smoke, a manual scan cap and rollback rehearsal. No Polar checkout, portal or webhook activation is required or authorized for this mode.
- **Paid Polar launch (not this pilot).** [Billing #83](https://github.com/sodown4thecause/vantage-vinext/issues/83) gates charging the first customer only, not the free pilot. Requires every free-pilot gate plus the paid-only Billing blocker below. Keep checkout off until staging evidence and separate approval clear paid activation.

## Free-pilot blockers to clear on staging

- [ ] **Public entry points:** check live/current routes against the pinned vinext candidate, including /, /sign-in, the legacy /auth/sign-up flow, /pricing, /tour, /launch, blog/RSS, /llms.txt, sitemap and search-index metadata. Resolve missing pages with tested parity or intentional redirects, not silent 404s. Validate authenticated journeys separately from public fixture demos. Confirm agent-protocol URLs only if enabled and advertised.
- [ ] **Customers and auth (#84 remains a gate):** inventory existing accounts, projects, saved data and stable external IDs even with zero subscribers. Verify passwordless signup/session/re-entry on staging, dry-run an idempotent OpenNext → vinext mapping for users, projects, paid access, saved data, and externally stable IDs on an isolated sanitized copy. Decide if existing users need to sign in again. Validate counts and no cross-tenant reads; test expired sessions and missed callbacks. No direct production writes from preflight.
- [ ] **Invite and authenticated smoke:** prove invite-only access is enforced server-side, including rejected uninvited access and expired invitations. In a signed-in browser prove invite/signup → own workspace → one permitted scan under a recorded manual scan cap; reject scans over the cap before provider calls. Record prior-user re-entry and cross-tenant denial evidence separately from public fixture demos. Do not run paid calls without separate approval.
- [ ] **Worker config:** record approved Worker/env, runtime/package pins, bindings, secret *names only*, database/region, callback URLs, queues/DLQ, workflows/cron schedules, billing and email endpoints, limits and observability. Compare generated binding types and deployment config. Prove a single scheduler owner, idempotent replay and behavior when a binding/provider is absent. Disable staging paid calls unless separately approved.
- [ ] **QA and rollback rehearsal:** record build SHA, CI, smoke and Workers results, route/status/latency errors plus a representative hosted first scan. Keep previous worker and config available; rehearse rollback on staging; use backwards-compatible schema or a verified tested restoration and reconciliation plan. Record the limits of rollback for jobs/subscriptions/writes after switch. Keep the old Worker available until signed off.

---

## 1. Route and status inventory

Routing convention: Next.js App Router layout in `app/`, served by vinext on Workers (`worker/index.ts` default-exports `vinext/server/fetch-handler`, with `scheduled` and `queue` handlers in the same file). `cloudflare.config.ts` `assets.runWorkerFirst: ["/*", "!/_next/static/*", …]` sends every route through the Worker. **There is no `middleware.ts`** — gating is per route, not edge middleware.

**Public routes (no session):**

| Route | Behavior / guard |
|---|---|
| `/` | Landing page |
| `/blog`, `/blog/[slug]`, `/blog/rss.xml` | MDX content |
| `/pricing` | Static copy; states invite-only, checkout disabled, links `/sign-in` |
| `/sign-in` | OTP sign-in form |
| `/tour` → `/#example`, `/launch` → `/` | Intentional 302 redirects (free-pilot answers, not silent 404s) |
| `/auth/sign-up` → `/sign-in` | Intentional 302; no account is created (invite-safe) |
| `/auth.md`, `/llms.txt`, `/sitemap.xml`, `/robots.txt` | Metadata/agent docs |
| `/.well-known/oauth-*`, `/oauth/{register,token,revoke}` | OAuth server surface |
| `/api/auth/[...all]` | Better Auth handler (email OTP only) |
| `/api/public/ping` | **Fail-closed**: 404 unless `ENABLE_PUBLIC_PING` is exactly `"true"`; never gated on `NODE_ENV` (`app/api/public/ping/route.ts`) |

**Session-gated routes** — all four `/workspace/*` pages and every `/api/workspace/*` route (approvals, artifacts, exemplars, exemplars/export, first-scan, followups, interview, learning/*, ledger, orchestrator, reply-brief). Single guard: `authorizeWorkspace()` in `lib/workspace/access.ts` — resolves the session (401 if none), enforces workspace membership (403 on mismatch); an absent `workspaceId` resolves to the session's own workspace. Session resolution is centralized and fail-closed (`lib/auth/session.ts`): a session-lookup error logs and returns null (signed-out render, never a 500).

**Feature flags and env gates:**

| Variable | Effect |
|---|---|
| `ENABLE_PUBLIC_PING` | `= "true"` only in tests/staging; absent → ping 404s. Never production. |
| `VANTAGE_BACKEND` | `= memory` authorizes one dev workspace. **Never set on staging/production.** |
| `INVITE_REQUIRED` | `= "true"` turns the invite gate on; anything else is off (current behavior). **Staging and production set `"true"` deliberately.** |
| `SIGNUP_ALLOWLIST` | Comma-separated invited emails, trimmed, case-insensitive. Gate on + empty/unset → everyone rejected (fail-closed). |
| `VANTAGE_OTP_DELIVERY` | `resend` (default; requires `RESEND_API_KEY`) or `log` (code to Worker logs, sends nothing). Explicitly set, **never inferred from `NODE_ENV`**. |
| `VANTAGE_PAID_PROVIDERS_ENABLED` | Never set by anyone (AGENTS.md hard boundary 3). |

Known gap worth one line: OTP endpoints have **no rate limiting** visible in the auth config — acceptable for the invite-gated pilot, revisit before any public open sign-up.

## 2. Data ownership and migration state

Client: `lib/db/client.ts` — `drizzle-orm/neon-http` + `@neondatabase/serverless`, connection string `DATABASE_URL` (`TEST_DATABASE_URL` under VITEST). **The HTTP driver has no interactive transactions** — any new gate code must stay single-statement or retry-based (existing patterns do exactly that).

**22 tables** in `lib/db/schema.ts` (direct count this session; `scanRunStatus`/`scanRunKind` are enums, not tables). Journaled migrations `drizzle/0000_init … 0003_evidence_retrieval_offsets` are applied from empty by the CI migration test (`test/00-db-migration.test.ts`, which asserts pgvector is present and **refuses any database whose path does not contain `test`** — that guard lives in the test lane only; a staging runtime `DATABASE_URL` is not affected by it).

| Area | Tables (schema.ts line) | Migration state |
|---|---|---|
| Better Auth | `user` (57), `session` (71), `account` (92), `verification` (122) | ✅ journaled 0000 |
| Tenancy | `workspaces` (143), `workspace_members` (153; one workspace per user via `workspace_members_user_unique`) | ✅ journaled 0000 + 0001 |
| Product | `workspace_context` (173), `saved_artifacts` (186), `evidence` (209), `evidence_chunks` (246, pgvector), `retrieval_logs` (277) | ✅ journaled 0000 + 0002 + 0003 |
| OAuth | `oauth_clients` (303), `oauth_authorization_codes` (313), `oauth_tokens` (325) | ✅ journaled 0000 |
| Jobs | `scan_runs` (367) | ✅ journaled 0002 |
| Usage | `usage_events` (409) | ✅ journaled 0000 |
| Learning/exemplars | `exemplars` (429) | ⏸ **pending** `drizzle/pending/0004_exemplars.sql` |
| Learning | `learning_skill_versions` (481), `learning_eval_runs` (535), `learning_eval_scores` (574) | ⏸ **pending** `drizzle/pending/0005_learning.sql` |
| Ledger | `workspace_ledger` (619) | ⏸ **pending** `drizzle/pending/0006_workspace_ledger.sql` |
| Follow-ups | `followup_watches` (649) | ⏸ **pending** `drizzle/pending/0007_followups.sql` |

**Approval path for pending SQL:** Liam approves the specific SQL file → it moves from `drizzle/pending/` into the journaled `drizzle/` folder (the schema comments at `lib/db/schema.ts:429,479,618,648` and the store shortcuts in `lib/learning/engine.ts`, `lib/followup/store.ts` all point at this) → `test/00-db-migration.test.ts` migrates from empty through the journal and covers it. Until then, a fresh staging DB will not have those tables, the in-memory store shortcuts stay active, and the follow-ups API **fails closed with 500** on a non-memory backend (by design until 0007 is approved).

Consequence for staging: the smoke run exercises only the 16 journaled tables (auth → workspace → evidence → scan). Ledger, exemplars and follow-ups are recorded red in the sheet, owned by the approval decision above. #84 owns the existing-account inventory over the approved auth/workspace/artifact tables.

## 3. Scheduled jobs and queue ownership

One Worker, three event surfaces (`cloudflare.config.ts`): `fetch` (vinext), `scheduled` (hourly cron `0 * * * *`), `queue` consumer; plus the `ScanWorkspace` Workflow export.

- **Cron (production only):** `worker/index.ts scheduled()` → `enqueueDueScans` (`lib/jobs/scan.ts:190`) gives each due workspace one run row and dispatches. The tick deliberately never throws — the next tick re-derives due workspaces from the database.
- **Queue:** `vantage-scan-jobs`, `maxBatchSize: 10`, `maxRetries: 3`, `maxConcurrency: 2`, DLQ `vantage-scan-jobs-dlq`. Consumer `worker/index.ts queue()` → `runScanJob` (`lib/jobs/scan.ts:342`) is **idempotent through its claim** (`claimScanRun:217`). Malformed messages are acked; failures retry, then land in the DLQ.
- **Dispatch order is queue → workflow → none** (`dispatchScanRun`, `lib/jobs/scan.ts:100-118`): the state machine never depends on a binding existing — this is exactly why staging, which binds no workflow, is safe.
- **Single scheduler owner:** the production Worker is the only cron. Staging declares **no scheduled trigger and no workflow binding** ("staging stays manual"), enforced fail-closed by `assertNoSharedResources` (throws on any unsuffixed name) and `test/staging-target-config.test.ts`. A second scheduler would duplicate spend — this guard is what makes that structurally impossible rather than procedurally discouraged.
- **Replay:** re-delivering a queue message is safe (claim already-held runs); replaying a scan run is safe (idempotent claim + single run row per workspace per due window).

## 4. Staging configuration record

**Targets** (`cloudflare.config.ts`, selected by `VANTAGE_CF_TARGET`; anything but `production|staging` throws):

| Resource | Production | Staging |
|---|---|---|
| Worker | `vantage-vinext` | `vantage-vinext-staging` |
| Scan queue | `vantage-scan-jobs` | `vantage-scan-jobs-staging` |
| DLQ | `vantage-scan-jobs-dlq` | `vantage-scan-jobs-dlq-staging` |
| Workflow | `vantage-scan` | `vantage-scan-staging` (declared for production only; **no staging binding**) |
| Cron trigger | `0 * * * *` | **none** (manual only) |
| URL | (switch-window decision) | `https://vantage-vinext-staging.<account>.workers.dev` — default workers.dev host, no DNS change |

**Real deploy path** (config is code — there is no `wrangler.toml`; see `docs/staging-dogfood.md`). `pnpm deploy:staging` → `scripts/staging-target-preflight.mjs` → after all gates pass it runs `pnpm build`, then `pnpm exec cf deploy --prebuilt` (deploys the existing Build Output without rebuilding; `--provision` stays at its default so the **first deploy creates the staging queue and DLQ**). `pnpm deploy` (generic) is disabled unconditionally and must never target the unsuffixed Worker. The preflight refuses unless **all** of:

1. `VANTAGE_CF_TARGET=staging` is set explicitly in the environment;
2. `STAGING_DEPLOY_APPROVED` is set (approval marker held outside the repo — merging code can never enable a deploy);
3. the evaluated staging config is the approved shape (every name `-staging`-suffixed, one manual queue consumer, no cron trigger, no workflow binding);
4. `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` are set and point at the staging workers.dev host.

Rehearse without deploying: `pnpm preflight:staging` (`--preflight-only`) prints the full resource delta and exits.

**Staging env/secret manifest** (secret *names only* here; values go in the `--secrets-file`, never committed):

| Variable | Staging value | Why |
|---|---|---|
| `DATABASE_URL` | the fresh staging Neon branch — **never production** | system of record |
| `BETTER_AUTH_SECRET` / `AUTH_SECRET` | fresh random value, not the production one | session signing |
| `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL` | `https://vantage-vinext-staging.<account>.workers.dev` | preflight gate 4 |
| `INVITE_REQUIRED` | `true` | invite gate on (deliberate, per this record) |
| `SIGNUP_ALLOWLIST` | the pilot invite list (Liam's emails) | fail-closed allowlist |
| `VANTAGE_OTP_DELIVERY` | `log` | smoke authenticates from Worker logs; no `RESEND_API_KEY` needed |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | deploy environment only (not Worker vars) | `cf deploy` credentials |
| *never set* | `VANTAGE_BACKEND`, `VANTAGE_PAID_PROVIDERS_ENABLED`, `ENABLE_PUBLIC_PING` | escape hatches must stay off |

**Staging DB name guard (read before the first migrate):** the repo's own test lane refuses to run destructive migrations against any database whose name does not contain `test` (`test/00-db-migration.test.ts:16`). That guard does not apply to the staging runtime `DATABASE_URL`, but **name the staging Neon branch so its path contains `test`** (e.g. `…/neonDB/vantage-staging-test`) so the two never collide if test tooling is ever pointed at staging. If a branch name was already issued without `test` in it, note it in the smoke record rather than renaming mid-run.

**Local development note:** OTP delivery now defaults to `resend`, which throws without `RESEND_API_KEY`. Local dev and test setups must set `VANTAGE_OTP_DELIVERY=log` explicitly (`test/setup.ts` does this for the vitest lanes; add it to your `.env.local` for `pnpm dev`).

## 5. Staging smoke run (executable runbook — approved 8 Dec 2026)

Manual scan cap for this run: **one** permitted scan, decided up front. Any second scan request is a stop-and-record event, not a re-run.

> **Credentials precondition:** `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `STAGING_DATABASE_URL` must be injected into the environment (secrets, never written to the repo). Every `<>` below is filled from them or from the staging account.

**Step 0 — Apply migrations to the staging DB (only the 16 journaled tables exist afterwards):**

```sh
DATABASE_URL="$STAGING_DATABASE_URL" corepack pnpm exec tsx -e '
import { drizzle } from "drizzle-orm/neon-http";
import { migrate } from "drizzle-orm/neon-http/migrator";
await migrate(drizzle(process.env.DATABASE_URL!), { migrationsFolder: "./drizzle" });
console.log("journaled migrations applied");'
```

Expected: `journaled migrations applied`, exit 0. Confirm scope: `select tablename from pg_tables where schemaname='public' order by 1;` must list the 16 journaled tables and **not** `exemplars`, `learning_*`, `workspace_ledger`, `followup_watches`.

**Step 1 — Rehearse the preflight (nothing built or deployed):**

```sh
VANTAGE_CF_TARGET=staging STAGING_DEPLOY_APPROVED=1 \
BETTER_AUTH_URL="https://vantage-vinext-staging.<account>.workers.dev" \
NEXT_PUBLIC_APP_URL="https://vantage-vinext-staging.<account>.workers.dev" \
corepack pnpm preflight:staging
```

Expected: `Preflight passed (--preflight-only): nothing was built or deployed.` plus the full resource delta printed.

**Step 2 — Deploy staging (first run creates the queue and DLQ):**

```sh
cat > /tmp/staging-secrets.env <<'EOF'   # /tmp only — never committed
DATABASE_URL=<STAGING_DATABASE_URL>
BETTER_AUTH_SECRET=<fresh-random-secret>
INVITE_REQUIRED=true
SIGNUP_ALLOWLIST=<pilot-invite-emails>
VANTAGE_OTP_DELIVERY=log
EOF
VANTAGE_CF_TARGET=staging STAGING_DEPLOY_APPROVED=1 \
BETTER_AUTH_URL="https://vantage-vinext-staging.<account>.workers.dev" \
NEXT_PUBLIC_APP_URL="https://vantage-vinext-staging.<account>.workers.dev" \
corepack pnpm deploy:staging -- --secrets-file=/tmp/staging-secrets.env && rm -f /tmp/staging-secrets.env
```

Expected: build succeeds, `cf deploy --prebuilt` deploys `vantage-vinext-staging`, delta shows queue + DLQ created, **no** cron trigger. Record the deployed version id and wall-clock latency of the deploy.

**Step 3 — Public entry points walk** (fill from the section-1 inventory; record status per route and any console errors):

```sh
BASE="https://vantage-vinext-staging.<account>.workers.dev"
for p in / /pricing /sign-in /blog /blog/rss.xml /llms.txt /sitemap.xml /robots.txt /auth.md /tour /launch /auth/sign-up; do
  printf '%s -> %s\n' "$p" "$(curl -s -o /dev/null -w '%{http_code} %{time_total}s' "$BASE$p")"
done
curl -s -o /dev/null -w 'ping -> %{http_code}\n' "$BASE/api/public/ping"   # expect 404 (flag off)
```

Expected: landing/pricing/sign-in/blog 200; `/tour` 302 → `/#example`; `/launch` 302 → `/`; `/auth/sign-up` 302 → `/sign-in`; ping **404**. Latency numbers recorded per route.

**Step 4 — Invite gate proof on the deployed Worker** (the sheet's gate 1):

```sh
# a) unallowlisted email must be refused BEFORE a code is sent
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$BASE/api/auth/email-otp/send-verification-otp" \
  -H 'content-type: application/json' \
  -d '{"email":"not-invited@example.com","type":"sign-in"}'   # expect 403, nothing in logs
# b) allowlisted email gets a code — read it from Worker logs (VANTAGE_OTP_DELIVERY=log)
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$BASE/api/auth/email-otp/send-verification-otp" \
  -H 'content-type: application/json' \
  -d '{"email":"<allowlisted-invite>","type":"sign-in"}'                       # expect 200
# fetch the code: Cloudflare dashboard → Workers → vantage-vinext-staging → Logs (or `cf tail`)
CODE="<code from the log line '[auth] sign-in code for <invite>: NNNNNN'>"
```

Expected: (a) 403 and **no** log line for that email; (b) 200 and one log line carrying a 6-digit code. Record both plus the log excerpt.

**Step 5 — Signup → workspace → one permitted scan:**

```sh
curl -s -c /tmp/staging-cookies.txt -o /dev/null -w '%{http_code}\n' -X POST "$BASE/api/auth/sign-in/email-otp" \
  -H 'content-type: application/json' -d "{\"email\":\"<allowlisted-invite>\",\"otp\":\"$CODE\"}"  # expect 200
curl -s -b /tmp/staging-cookies.txt -o /dev/null -w '%{http_code} %{time_total}s\n' "$BASE/workspace"  # expect 200
curl -s -b /tmp/staging-cookies.txt -X POST "$BASE/api/workspace/first-scan" \
  -H 'content-type: application/json' -d '{}'                                                    # one scan, cap = 1
```

Expected: 200 sign-in with `better-auth` cookie; `/workspace` 200 (workspace auto-provisioned for the allowlisted user); scan accepted. Then in Workers → Logs: the queue message consumed by `vantage-scan-jobs-staging`, one `scan_runs` row, workflow absent and dispatch falling through "queue → none" cleanly. Record request latencies and the scan end-to-end duration. Confirm no provider spend beyond the approved cap and DLQ depth 0.

**Step 6 — Queue cycle + manual-scheduler check (the sheet's gate 4):** confirm from the deploy delta and a `curl -s "$BASE/api/public/ping"`-style probe that no cron trigger exists on staging, then verify one manual queue consume (step 5) with `claimScanRun` holding the claim: re-delivering the same message (Cloudflare → Queues → peek/redeliver) must not duplicate the run row.

**Step 7 — Rollback rehearsal (section 6) on staging:** redeploy the previous staging Worker version from the deploy delta/versions list, verify `/sign-in` still 200 and a signed-in request still 200, then record the time-to-rollback. This is the rehearsal the sheet's gate 10 needs on staging.

**Evidence record (fill at run time — do not mark green from this template):**

| Check | Result | Evidence |
|---|---|---|
| Migrations applied to staging DB (16 tables) | | |
| Preflight delta printed, no cron/workflow | | |
| Deploy version id + deploy latency | | |
| Public route statuses + latencies | | |
| Unallowlisted email → 403, no code sent | | |
| Allowlisted OTP from logs → sign-in 200 | | |
| `/workspace` 200, workspace provisioned | | |
| One permitted scan, DLQ depth 0, replay no-dup | | |
| Rollback rehearsed, time-to-rollback | | |

## 6. Rollback plan

Rollback is procedural, not tooling — there is no automated rollback to inventory.

- **Keep the old Worker and its config available until sign-off.** The OpenNext legacy app stays deployable and its route/config recorded; nothing about the vinext deploy deletes it.
- **Rehearse on staging first** (smoke step 7): redeploy a previous version, verify sign-in and a signed-in request, record time-to-rollback. The same procedure is what production rollback uses, against the legacy Worker.
- **Reconcile writes since checkpoint:** do not blindly restore data over new writes. Before rolling back, note the checkpoint time; after rollback, reconcile writes and queue deliveries that happened since it (scan runs, evidence rows, usage events).
- **Rollback triggers** (any one stops the window): login or entitlement failures, cross-workspace reads, lost writes, duplicated spend or queues.
- **Rollback procedure:** stop new producers (staging: nothing schedules, so pause manual triggers; production: the cron is the only producer — disable the schedule first), restore the prior route/config so traffic returns to the legacy Worker, reconcile the checkpoint writes, then test old flows before considering the incident closed.
- **Limits:** jobs already in flight at switch time finish against whichever Worker owns the queue; the claim mechanism prevents double execution but not stranding — check the DLQ and `scan_runs` for orphans after any rollback.

## Paid-only blocker (#83)

- [ ] **Billing (paid launch only):** validate the pinned candidate against #83; this is not a free-pilot sign-off gate. Live audit displayed $19/month and $48/year; those are observations, not proof of actual charged price or margin. Check live Polar SKUs and net unit costs with real mix and p95 data. Preserve old subscribers' entitlements, match visible price to checkout, prove signed idempotent webhooks/cancel/downgrade, and enforce atomic spend caps. Do not guess a new price or provision SKUs from this app.

## Billing and migration handoff

OpenNext reference paths: app/pricing/page.tsx, app/api/billing/checkout/route.ts, app/api/billing/portal/route.ts, app/api/webhooks/polar/route.ts, and lib/billing/{products,entitlement,sync,webhook}.ts. The old price text is a label, not the amount Polar necessarily charges; its local product config also contains sandbox placeholders. Do not copy either into the new app as a billing contract. The old entitlement query reads billing_subscription by user and the legacy workspace owner; vinext currently has a workspace plan flag and workspace members, not the same billing tables. Reconcile both before asserting paid customer parity. See [billing #83](https://github.com/sodown4thecause/vantage-vinext/issues/83) and [migration #84](https://github.com/sodown4thecause/vantage-vinext/issues/84).

## Switch window (founder only after the applicable gates)

1. Record approved build SHA, maintenance/comms plan, old route/bindings, migration and rollback owners, criteria and timebox; take a tested backup/checkpoint. Pause duplicate scheduled producers during the transition.
2. Apply only approved migration and switch the route. Verify public pages, previous user re-entry and one queue cycle. For the free pilot, verify checkout and paid CTAs remain off; verify paid access and webhook routing only for a separately approved paid launch. Confirm only one active scheduler and watch errors, latency, provider spend and DLQ growth.
3. Roll back on login/entitlement failures, cross-workspace reads, lost writes or duplicated spend/queues: stop new producers, restore old route/config, reconcile writes and webhook deliveries since checkpoint, then test old flows. Do not blindly restore data over new writes.

No Cloudflare, production Neon, or Polar changes were made to write this runbook.
