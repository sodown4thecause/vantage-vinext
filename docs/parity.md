> **Archived reference: not an active plan.** See the [current product frame](product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

Status: **close-out report (2026-11-09)**. Route inventory taken from a real OpenNext build; build time and bundle size measured on this VM. Cold-start CPU and request latency remain `unknown` — they need a deployed endpoint, which is a rule-2 checkpoint below.

# OpenNext parity map + measurement report (vinext rebuild)

Every page, API route, job and integration in `sodown4thecause/vantage` (OpenNext / Next 16.4.3) mapped to its status in this repo (vinext on Cloudflare Workers). The inventory is generated from the OpenNext source tree, not from memory; the pinned-contract table below is the behavioral baseline the contract test enforces.

- **Baseline source (inventory/shapes):** `sodown4thecause/vantage` @ `71c667aef99573b32ea690255318ddbac727869a` (`~/work/repos/vantage-opennext`, shallow clone, 2026-11-08)
- **This repo:** `sodown4thecause/vantage-vinext` @ `27f2a0a` (2026-11-09)
- **Contract fixture:** [`test/fixtures/parity/contracts.json`](../test/fixtures/parity/contracts.json)
- **Contract test:** [`test/parity-routes.contract.test.ts`](../test/parity-routes.contract.test.ts) — ported routes fail CI if their exported handlers drift from the baseline; `pendingCeiling` may only fall and is now absent (every pinned route is ported).
- **Live smoke test:** [`test/parity-live.smoke.test.ts`](../test/parity-live.smoke.test.ts) — boots the built Worker and asserts status / content-type / body shape per pinned route (skip-with-reason only where credentials are genuinely required).

## Totals

| Surface | Baseline (OpenNext) | Ported here | Notes |
|---|---|---|---|
| Pages (`page.tsx`) | 24 | 5 | plus 4 vinext-only console pages |
| Routes (`route.ts`) | 51 (42 under `app/api`, 9 elsewhere) | 13 | route tree is smaller by design (see gaps) |
| Background jobs | hourly tick, digest cron, scan workflow, embed queue | 2 of 4 | workflow + hourly tick ported; digest and embed queue pending |
| Integrations | Neon, Better Auth, WorkOS, Firecrawl, X/AnyAPI, DataForSEO, Workers AI, R2, Vectorize, Polar, PostHog, Resend | 6 | see integrations table |

## Pinned contract routes (8)

Selection covers the high-value external surfaces: auth callback, workspace reads/flow, scan trigger, and external-agent/MCP surfaces. These 8 are enforced by the contract test and probed live by the smoke test.

| # | Method(s) | Path | Auth | Request shape | Response shape | Baseline measure |
|---|---|---|---|---|---|---|
| 1 | GET, POST | `/api/auth/[...path]` | Public; delegated to auth handler (session-mutating). | Path-driven; delegated to `auth.handler()` at request time. | Status/content/body delegated to auth provider (opaque). | unknown (needs deploy) |
| 2 | GET, POST | `/api/workspace/first-scan` | `authorizeWorkspace`; unauthorized returns 404 to avoid leaking existence. | GET query `workspaceId` (uuid). POST JSON `{ workspaceId: uuid }`. | GET 200 JSON `{ run: {...}\|null, nextScanAt:ISO, timeZone, scanHealth, reason }`, `cache-control: no-store`; 503 when unavailable. POST 202 JSON `{ status }`; 503 when `status==="failed"`. | unknown (needs deploy) |
| 3 | GET, POST | `/api/workspace/artifacts` | `authorizeWorkspace`; 400 invalid, 403 forbidden. | GET query `workspaceId` (uuid). POST JSON `{ workspaceId:uuid, lane, title:string(1-200), blocks:blockListSchema }`. | GET 200 JSON `{ artifacts: array }`. POST 201 JSON `{ artifact }`; 409 `{ error:"limit_reached" }` at `MAX_SAVED_ARTIFACTS`. | unknown (needs deploy) |
| 4 | DELETE | `/api/workspace/artifacts/[id]` | `authorizeWorkspace`; 400 invalid, 403 forbidden, 404 not found. | Params `id` (uuid), query `workspaceId` (uuid). | 204 no body; 404 JSON `{ error:"not_found" }`. | unknown (needs deploy) |
| 5 | POST | `/api/workspace/interview` | `authorizeWorkspace`; 400/403/404/409 by state. | JSON `{ workspaceId, conversationId?, answer? xor confirm?, timeZone? }`. | 200 JSON interview response `{ conversationId, complete, ... }`; 409 `already_complete`. | unknown (needs deploy) |
| 6 | POST, GET, DELETE | `/api/mcp` | Bearer MCP token + workspace scoping; 404 when agent registration disabled. | POST JSON-RPC/MCP message (bearer required). | 200/4xx JSON-RPC envelope; GET/DELETE 404/405; `cache-control: no-store` on quota errors. Five tools (`get_workspace_context`, `search_evidence`, `list_saved_artifacts`, `draft_reply`, `render-ui`); `initialize` advertises `resources` and `resources/list|read|templates/list` serve the MCP App document `ui://render-ui/view.html` (`text/html;profile=mcp-app`). | unknown (needs deploy) |
| 7 | GET | `/auth.md` | Public discovery (404 when registration disabled; 503 when origin unconfigured). | none. | 200 `text/markdown; charset=utf-8`, `cache-control: public, max-age=300`. | unknown (needs deploy) |
| 8 | POST | `/api/public/ping` | Guarded public, **test/staging only**: 404 unless `ENABLE_PUBLIC_PING==="true"`. | none. | 200 JSON `{ ok: true }` when enabled; 404 JSON `{ error:"not_found" }` otherwise. | unknown (needs deploy) |

## Pages (24 baseline → 5 ported)

| Baseline page | vinext | Notes |
|---|---|---|
| `/` | ported | `app/page.tsx` |
| `/auth-agents` | ported | `app/auth-agents/page.tsx` |
| `/blog` | ported | in-repo MDX collections (Slice 5) |
| `/blog/[slug]` | ported | |
| `/workspace` | ported | console shell + first-scan/artifacts sections |
| `/admin/switches` | — | admin toggle UI; no consumer yet |
| `/auth-agents/claim` | — | agent identity claim flow (see `/agent/identity*` routes) |
| `/auth/[path]` | — | superseded by `app/sign-in` + `/api/auth/[...all]` |
| `/blog/tag/[tag]` | — | tag index |
| `/content` | — | vinext has `/workspace/content` lane console page instead |
| `/launch` | — | launch site |
| `/launch/[slug]` | — | |
| `/onboarding` | — | |
| `/opportunities/[id]` | — | |
| `/pricing` | — | |
| `/queue` | — | |
| `/reddit-rss-shutdown` | — | static landing page |
| `/review` | — | |
| `/seo` | — | vinext has `/workspace/seo` lane console page instead |
| `/settings/digest` | — | |
| `/settings/plan` | — | |
| `/settings/sources` | — | |
| `/success` | — | |
| `/tour` | — | |

**vinext-only pages (no baseline):** `/sign-in`, `/workspace/content`, `/workspace/geo`, `/workspace/seo` — the console-over-agents frame (ADR), which the baseline expresses as separate `/content`, `/seo` pages.

## API + non-API routes (51 baseline → 13 ported)

Generated from the OpenNext build. `Auth` is the guard the baseline source applies; `Request`/`Response` list the body kind and the status codes the handler returns.

| Path | Methods | Auth | Request | Response statuses | vinext status |
|---|---|---|---|---|---|
| `/agent/identity/claim` | POST | agent token | json body | 404,429 | not ported |
| `/agent/identity` | POST | agent token | json body | 404,429 | not ported |
| `/api/admin/switches` | GET,PUT | admin | json body | 400,403,404,500 | not ported |
| `/api/agent/well-known/oauth-authorization-server` | GET | public | — | 404,503 | **ported** → `app/.well-known/oauth-authorization-server` |
| `/api/agent/well-known/oauth-protected-resource` | GET | public | — | 404,503 | **ported** → `app/.well-known/oauth-protected-resource` |
| `/api/auth/[...path]` | GET,POST | public (provider) | — | delegated | **ported** → `app/api/auth/[...all]` |
| `/api/billing/checkout` | POST | signed-in user (session) | — | — | not ported (Polar) |
| `/api/billing/portal` | GET | signed-in user (session) | — | — | not ported (Polar) |
| `/api/collectors/hn` | POST | workspace member | — | — | not ported |
| `/api/collectors/producthunt` | POST | workspace member | — | — | not ported |
| `/api/collectors/reddit` | POST | workspace member | — | — | not ported |
| `/api/collectors/rss` | POST | workspace member | — | — | not ported |
| `/api/collectors/substack` | POST | workspace member | — | — | not ported |
| `/api/collectors/x` | POST | workspace member | — | — | not ported as HTTP; `lib/collectors/x` exists |
| `/api/collectors/youtube` | POST | workspace member | — | — | not ported |
| `/api/content/chat` | POST | workspace member | json body (`contentChatRequestSchema`) | — | not ported |
| `/api/content/drafts/[id]` | PATCH | workspace member | json body (`updateSchema`) | 400,404,500 | not ported |
| `/api/cron/digest` | POST | cron secret | — | 401,500 | not ported |
| `/api/cron/tick` | GET,POST | cron secret | — | 401,500 | **ported** → `scheduled()` in `worker/index.ts` (no HTTP route; cron trigger drives it) |
| `/api/drafts` | GET,POST | workspace member | json body | 201,400,500 | not ported |
| `/api/email/unsubscribe` | GET,POST | signed token | — | 400,503 | not ported |
| `/api/gtm/chat` | POST | workspace member | json body (`bodySchema`) | 400,403,404,429,503 | not ported |
| `/api/internal/embed/backfill` | POST | cron secret | — | 400,404,503 | not ported |
| `/api/internal/scan/build` | POST | cron secret | — | — | not ported as HTTP (logic in `lib/jobs/scan.ts`) |
| `/api/internal/scan/collect` | POST | cron secret | — | 404,502 | not ported as HTTP |
| `/api/internal/scan/due` | POST | cron secret | — | — | **ported** as `enqueueDueScans()` (no HTTP route) |
| `/api/internal/scan/embed` | POST | cron secret | — | — | not ported |
| `/api/internal/scan/finish` | POST | cron secret | — | — | not ported as HTTP (`finishScanRun`) |
| `/api/internal/scan/first` | POST | cron secret | — | 404 | not ported as HTTP |
| `/api/internal/scan/plan` | POST | cron secret | — | 409 | not ported as HTTP |
| `/api/internal/scan/rollup` | POST | cron secret | — | — | not ported |
| `/api/mcp` | POST,GET,DELETE | bearer MCP token | json body | 202,400,404,405,429 | **ported** → `app/api/mcp`; five tools incl. MCP Apps `render-ui` + `ui://render-ui/view.html` |
| `/api/opportunities/run` | POST | workspace member | json body | 400,500 | not ported |
| `/api/outcomes` | GET,POST | workspace member | json body | 201,400,500 | not ported |
| `/api/pipeline/run` | POST | workspace member | json body | 400,500 | not ported |
| `/api/plays` | GET,POST,PATCH | workspace member | json body | 201,400,404,500 | not ported |
| `/api/profile` | GET,POST | workspace member | json body | 201,400,403,404,500 | not ported |
| `/api/public/ping` | POST | public (guarded) | — | 404 | **ported** → `app/api/public/ping` |
| `/api/sources` | GET | workspace member | — | 400,500 | not ported |
| `/api/webhooks/polar` | POST | signature | — | — | not ported |
| `/api/workspace/artifacts/[id]` | DELETE | workspace member | — | 204,400,404,500 | **ported** → `app/api/workspace/artifacts/[id]` |
| `/api/workspace/artifacts` | GET,POST | workspace member | json body (`blockListSchema`,`bodySchema`) | 201,400,409,500 | **ported** → `app/api/workspace/artifacts` |
| `/api/workspace/first-scan` | GET,POST | workspace member | json body | 404,503 | **ported** → `app/api/workspace/first-scan` |
| `/api/workspace/interview` | POST | workspace member | json body (`bodySchema`) | 400,404,409,500 | **ported** → `app/api/workspace/interview` |
| `/auth.md` | GET | public | — | 404,503 | **ported** → `app/auth.md` |
| `/blog/rss.xml` | GET | public | — | — | not ported |
| `/llms.txt` | GET | public | — | — | not ported |
| `/oauth/register` | POST | public (DCR) | json body | 404,429 | **ported** → `app/oauth/register` |
| `/oauth/revoke` | POST | public | — | 200,404,429,503 | **ported** → `app/oauth/revoke` |
| `/oauth/token` | POST | public (PKCE) | — | 404,429 | **ported** → `app/oauth/token` |
| `/seo/chat` | POST | workspace member | json body (`bodySchema`) | — | not ported |

**vinext-only routes (no baseline):** `app/api/hello` (scaffold smoke route), `app/api/workspace/approvals` + `[id]` (Slice 7 durable approval RPC), `app/.well-known/*` (RFC 9728/8414 documents the baseline serves under `/api/agent/well-known/*`).

## Jobs

| Baseline job | Trigger | vinext | Status |
|---|---|---|---|
| Hourly scan tick | cron `0 * * * *` → `/api/cron/tick` → `/api/internal/scan/due` | `scheduled()` in `worker/index.ts` → `enqueueDueScans()` | **ported** |
| Scan workflow | Workflow `vantage-scan` (`ScanWorkspace`) | `exports.ScanWorkspace` in `cloudflare.config.ts` + `lib/jobs/scan-workflow.ts` | **ported** |
| Digest cron | cron → `/api/cron/digest` | `MorningDigestAgent` exists in `lib/agents`; no cron route/binding yet | not ported |
| Embed queue | Queue `vantage-embed-jobs` (+ DLQ), `max_batch_size 10 / retries 3 / concurrency 2` | vinext declares `SCAN_QUEUE` (`vantage-scan-jobs` + DLQ) for scan runs; no embed queue | not ported |

## Integrations

| Integration | Baseline use | vinext | Status |
|---|---|---|---|
| Neon Postgres | system of record; pgvector + tsvector search | `@neondatabase/serverless` + `drizzle-orm`; `lib/db/schema.ts` (pgvector 768-dim, generated `tsvector` + GIN index); migrations `0000`–`0002` | **ported** |
| Better Auth (Neon Auth fallback) | human sessions + OTP | `lib/auth` (Better Auth + Resend OTP) | **ported** |
| WorkOS AuthKit | primary human auth (D3) | — | not ported (checkpoint: WorkOS org) |
| Firecrawl | forum/dev-community sweep | `lib/firecrawl` | **ported** |
| X ladder (AnyAPI primary) | X collection without official API | `lib/x` (`client`, `gateway`) + `lib/anyapi` | **ported** |
| Workers AI | embeddings + `bge-reranker-base` rerank | `lib/rag/ai.ts` reads `env.AI`; **binding not yet in `cloudflare.config.ts`** | partial |
| DataForSEO | keyword/SERP/backlink via tiered router | — (`lib/agents/roster.ts` names the owning agent) | not ported |
| R2 | artifact blobs (`ARTIFACTS`) | — | not ported |
| Vectorize | baseline vector index | — (deliberate: pgvector is the plan, D1) | not ported (by design) |
| Polar billing | checkout/portal/webhook | — | not ported |
| PostHog analytics | product analytics | `lib/analytics` (`posthog-node` workerd edge export; env-gated, `flushAt: 1`, `flushInterval: 0`) | **ported** (direct Cloud, no proxy Worker) |
| Resend | sign-in code + digest email | `lib/auth/email.ts` | **ported** (OTP only) |

## Measurements (this repo vs OpenNext baseline)

Method: local builds on this VM (2026-11-09, warmed pnpm store, no deploy). "OpenNext cf:build" is the deployed-adapter build; "vinext build" produces the whole Worker bundle, so they are the comparable pair.

| Metric | OpenNext baseline | vinext | Method / condition |
|---|---|---|---|
| Cold `next build` (app only) | **54.87 s** wall (Turbopack compile 22.0 s) | — | `/usr/bin/time pnpm build`, fresh `.next` |
| Full Worker bundle build | **35.28 s** wall (6.0 s rebuild + bundling; cold next build is 54.87 s first) | **8.8–11.2 s** wall (two runs) | `/usr/bin/time`; vinext = `pnpm build` |
| Build output (total) | `.next` **176 MB**; `.open-next` **46 MB** | `.cloudflare/output` **13 MB** | `du -sh` |
| Build output (excl. source maps) | `.open-next` **39.3 MB** (server `handler.mjs` 11.1 MB) | **2.7 MB** | `find -size` sum |
| Server/Worker entry | `worker.js` 2.2 KB (wrapper) + `server-functions/default/handler.mjs` 11.1 MB | `bundle/index.js` 252 KB raw / **65 KB gzip** | `ls -l`, `gzip -c \| wc -c` |
| SSR bundle | (inside `handler.mjs`) | `bundle/ssr/index.js` 294 KB raw / **92 KB gzip** | same |
| Analytics addition (`posthog-node` 5.64.0) | — | main bundle +303 B raw / +103 B gzip; lazy `posthog-*.js` chunk 184.5 KiB raw / **56.1 KiB gzip**; output 2.69 → 2.87 MB non-map | `pnpm build`, baseline `8564cb7` vs change, 2026-11-09 |
| MCP Apps card (`@json-render/mcp` 0.22.0) | — | lazy MCP route chunk **1.17 MiB raw / 332 KiB gzip** (holds the 1,123 KiB inline iframe HTML); main bundle **258,711 B raw (unchanged) / 66,445 B gzip (+2 B)**; SSR unchanged; output 2.87 → 4.04 MB non-map; build 11.5 s wall | `pnpm build`, baseline `042c543` vs change, 2026-11-09 |
| Cold-start CPU | unknown | unknown | needs a deploy (checkpoint) |
| Request latency p50/p95 | unknown | unknown | needs a deploy (checkpoint) |
| Test suite | baseline `vitest` | **55 files / 368 tests** — 47 files (304 tests) run; 8 DB-backed files skipped without `TEST_DATABASE_URL`; parity contract, live smoke, analytics, MCP Apps included | `pnpm test` |

Reading: the vinext Worker build is ~3× faster and its shipped bundle is ~14× smaller (2.7 MB vs 39.3 MB) than the OpenNext adapter bundle, with the main bundle at 65 KB gzip. CPU and latency stay `unknown` rather than guessed — they are only meaningful against a deployed endpoint.

## Checkpoint list for Liam (first Workers deploy)

Nothing below is created yet. This is the exact set a first `vantage-vinext-staging` deploy would need (AGENTS.md rules 1–2). The category (Workers Paid: DO/Queues/Workflows/cron) and Neon free tier are pre-approved; this list is the per-slice specifics for sign-off.

**Worker / resources**
- Worker `vantage-vinext` (staging `vantage-vinext-staging`) — single entry `./worker/index.ts`.
- Queue `vantage-scan-jobs` + DLQ `vantage-scan-jobs-dlq` (`max_batch_size 10`, `max_retries 3`, `max_concurrency 2`).
- Workflow `vantage-scan`, export `ScanWorkspace`.
- Cron trigger `0 * * * *`.
- Bindings declared: `ASSETS`, `SCAN_QUEUE`, `SCAN_WORKFLOW`.
- `placement: smart`, `observability: enabled`.

**Secrets / vars** (from `process.env` in `lib`/`app`/`worker`)
- `DATABASE_URL` (Neon pooled/serverless connection string) — secret.
- `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `AUTH_SECRET`, `AUTH_EMAIL_FROM` — secret/var.
- `NEXT_PUBLIC_APP_URL` — var (build-time).
- `RESEND_API_KEY` — secret (sign-in OTP; must be set before any production sign-in).
- `FIRECRAWL_API_KEY`, `FIRECRAWL_CREDIT_USD`, `ANYAPI_API_KEY` (X only), `TREG_TOKEN` (all five search providers; the other keys are then not needed), `TINYFISH_API_KEY` — secrets/vars for collection.
- `POSTHOG_PROJECT_TOKEN` — secret; analytics is a no-op until it is set (no client is built). `POSTHOG_HOST` — var, defaults to `https://us.i.posthog.com`.
- `ENABLE_PUBLIC_PING` — var, **must stay unset/false** outside test/staging (fail-closed 404).
- `VANTAGE_BACKEND` (`memory` only for tests; unset in staging → fail-closed until Neon is wired).
- `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` — Google Cloud OAuth web client for Search Console connect (secrets; not set on staging/production yet).
- `GSC_TOKEN_ENCRYPTION_KEY` — base64 32-byte AES-256-GCM key encrypting stored Google refresh tokens at rest (secret; not set on staging/production yet). Rotating it requires reconnecting Search Console.
- `GSC_OAUTH_REDIRECT_URI` — optional var overriding the callback URL derived from the request origin.

**Neon**
- Project + branch; `DATABASE_URL` above; `pgvector` extension enabled for `embedding vector(768)`.
- Migrations through `0013_learning_one_promoted` applied to the branch; `0018_google_search_console_connections` adds `google_search_console_connections` keyed by `(workspace_id, user_id)` (see `docs/google-search-console.md`).

**Still needed for a *complete* parity deploy (not in `cloudflare.config.ts` yet)**
- Workers AI `AI` binding (embeddings + rerank) — code reads `env.AI` but the binding is undeclared.
- Durable Object classes from `lib/agents/registry.ts` (checkpoint list in that file) — not yet applied to config.
- R2 `ARTIFACTS` bucket (artifact blobs), embed Queue (`vantage-embed-jobs` + DLQ).
- WorkOS organisation (primary human auth) if we move off Better Auth.

## Known divergences (intentional)

- `Vectorize` is not ported: pgvector + `tsvector`/`ts_rank` in Neon is the plan (D1). Baseline used Vectorize as the index.
- `/api/auth/[...path]` → `/api/auth/[...all]`; `/api/agent/well-known/*` → root `/.well-known/*` (RFC 9728/8414 canonical paths).
- Internal scan step routes are functions in `lib/jobs`/`lib/scan`, not separate HTTP endpoints — the cron trigger and queue consumer call them in-process.
- Console lanes (`/workspace/{content,seo,geo}`) replace the baseline's separate `/content`, `/seo` pages (ADR: console over live agents).

## Measurement policy

- Record `unknown` rather than estimating. Fill a cell only with a number captured from a build or deployment, and note the date/environment.
- Add rows only for routes that carry traffic, money, or external-agent contracts; do not grow this into a prose inventory.
- When a pinned route is intentionally diverged in the vinext port, record the divergence reason in the implementing PR and update the fixture/contract test in the same change.

## Next parity work

- Port the remaining money/agent surfaces first: Polar billing (+ webhook), `/api/webhooks/polar`, `/api/plays`/`/api/outcomes`, DataForSEO-backed `/seo/chat`/`/api/gtm/chat`.
- Digest cron + embed queue (jobs 3–4) once the digest agent and embed pipeline land.
- Capture cold-start CPU and request latency against the approved staging deploy, then replace the `unknown` cells above.
