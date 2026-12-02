# Issue #82 Public Entry-Point Parity — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (inline execution — the user already pinned the method: TDD-first, local commits on `feat/82-public-route-parity`, no PR yet).

**Goal:** Make every public route in `docs/cutover.md` answer with tested parity or an intentional free-pilot redirect — no silent 404s — and clean ContextForDev public branding.

**Architecture:** Add the four missing text/feed surfaces as `route.ts` handlers (the repo's `app/auth.md/route.ts` precedent for dotted root paths), add three legacy-redirect handlers plus one honest free-pilot `/pricing` page, and fix the two public "Vantage" leaks. All new unit assertions live in `test/public-route-parity.test.ts`; live HTTP probes run behind `SMOKE=1` against the built Worker.

**Tech Stack:** vinext 1.4.4 on Cloudflare Workers, Vite 8, vitest 4 (`next/navigation`/`next/link` stubs, `content-collections` test alias), Playwright 1.58 against `vite preview`.

**Spec:** `docs/cutover.md` §Free-pilot blockers "Public entry points"; issue #82 comment 2 (public-route baseline, 29 Nov); `docs/parity.md` (un-ported `/blog/rss.xml`, `/llms.txt`); legacy reference `~/work/repos/vantage-opennext`.

## Audit table (candidate @ af14b35 vs legacy baseline)

| Entry point | Legacy (29 Nov GET) | Candidate before | Action |
|---|---|---|---|
| `/` | 200 | 200 | none (audited) |
| `/sign-in` | 404 | 200 | keep; fix h1 "Sign in to Vantage" |
| `/auth/sign-up` | 200 | **silent 404** | 302 → `/sign-in` (invite-safe: email-code is the only entry) |
| `/pricing` | 200 (paid CTAs) | **silent 404** | honest free-pilot page, zero checkout CTAs |
| `/tour` | 200 | **silent 404** | 302 → `/#example` (home worked example) |
| `/launch` | 200 | **silent 404** | 302 → `/` |
| `/blog` | 200 | 200 | keep; fix metadata description "building Vantage in public" |
| `/blog/rss.xml` | 200 | **silent 404** | port RSS route |
| `/llms.txt` | 200 | **silent 404** | port llms.txt route |
| `/sitemap.xml` | 200 | **silent 404** | add sitemap route |
| `/robots.txt` | 200 | **silent 404** | add robots route |

Branding leaks (public only): `app/sign-in/page.tsx:22`, `app/blog/page.tsx:9`, `content/blog/client-zero.mdx` (author + 3 body mentions), `content-collections.ts:25` zod default author, `content/blog/README.md:17`, `e2e/browser-journeys.spec.ts:138` (pins the old heading). **Out of scope, untouched:** agent protocol surfaces (`lib/agent/*` auth.md/MCP/prompts), consent page copy, auth email subject/from, DB type name — pinned by internal tests/route contracts.

## Global Constraints

- Zero Cloudflare/Neon/prod deploys, resource changes, or provider spend; local build/preview only.
- Checkout and paid CTAs OFF: no `$` amounts, no plan grid, no "Upgrade", no checkout form, no Polar on public pages.
- `test/fixtures/parity/contracts.json` untouched (8 pins stay; no pending ceiling rise).
- No push to main, no PR. Commits land locally on `feat/82-public-route-parity`.
- Public name is **ContextForDev**; "Vantage" stays internal (agent protocol, prompts, DB types).
- Test conventions: `vi.mock("content-collections", …)` per `test/blog-posts.test.ts`; env vars saved/restored per `test/public-ping-route.test.ts`; redirect pages are not used (handlers return the 302 directly).
- Redirect status is 302 (temporary): reversible pilot decision; Liam can flip to 301 at cutover.

## Review Focus

1. Legacy URL still 404s through the built Worker (vinext route collection misses dotted/handler-only segments) → smoke + e2e probes hit real HTTP.
2. A paid CTA leaks onto `/pricing` → unit + e2e assert absence of form/$/Upgrade/checkout/Polar.
3. "Vantage" reaches public metadata (blog description, bylines, RSS creator, llms.txt) → unit asserts across all four surfaces; content file lint-pinned.
4. Sitemap/RSS emit relative or private URLs → unit asserts absolute URLs and exclusion of `/sign-in`, `/workspace`.
5. `/auth/sign-up` destination is not invite-safe → redirect target pinned to `/sign-in`; no new auth surface is created.

---

### Task 0: Environment + baseline bundle measurement

- [ ] `pnpm install --prefer-offline --frozen-lockfile` (node_modules absent in this worktree).
- [ ] `pnpm build` on the untouched tree; record bundle bytes (`.cloudflare/output/v0/workers/default/bundle/{index.js,ssr/index.js}` raw+gzip, total output) for the before/after delta in the report.

### Task 1: `lib/site.ts` public identity helper

**Files:** Create `lib/site.ts`; Test `test/public-route-parity.test.ts` (new).
**Produces:** `SITE_NAME = "ContextForDev"`, `siteUrl(): string` (`SITE_URL` ?? `NEXT_PUBLIC_SITE_URL` ?? `NEXT_PUBLIC_APP_URL`, http/https candidates only, bare origin returned; `https://contextfor.dev` default), `absoluteUrl(path = "/"): string`.

- [ ] RED: `site identity` describe — SITE_NAME is "ContextForDev"; siteUrl resolves the `SITE_URL` ?? `NEXT_PUBLIC_SITE_URL` ?? `NEXT_PUBLIC_APP_URL` chain, keeps only http(s) candidates and returns the bare origin; absoluteUrl joins base + path. Env saved/restored.
- [ ] Run: `pnpm exec vitest run test/public-route-parity.test.ts` → FAIL (module not found).
- [ ] GREEN: implement `lib/site.ts` (pattern: `lib/auth/server.ts:25-28` env fallback).
- [ ] Re-run → PASS. Commit.

### Task 2: Legacy redirect handlers

**Files:** Create `app/auth/sign-up/route.ts`, `app/tour/route.ts`, `app/launch/route.ts` (each GET → 302).
- [ ] RED: `legacy public entry points` describe — GET() of each route returns 302 with `location` `/sign-in`, `/#example`, `/` respectively.
- [ ] Run → FAIL (routes missing).
- [ ] GREEN: three handlers returning `new Response(null, { status: 302, headers: { location } })`.
- [ ] Re-run → PASS. Commit.

### Task 3: Honest free-pilot `/pricing`

**Files:** Create `app/pricing/page.tsx` (+ `metadata`).
- [ ] RED: `/pricing free-pilot page` describe — renders "free pilot" copy, links `/sign-in`; no `<form`, no `/\$\d/`, no "Upgrade"/"checkout"/"Polar"; metadata title "Pricing" + canonical `/pricing`.
- [ ] Run → FAIL (page missing).
- [ ] GREEN: static page with `SiteHeader`, honest copy (invite-only, checkout disabled, no paid plans), one `/sign-in` CTA.
- [ ] Re-run → PASS. Commit.

### Task 4: ContextForDev branding cleanup

**Files:** Modify `app/sign-in/page.tsx`, `app/blog/page.tsx`, `content/blog/client-zero.mdx`, `content-collections.ts`, `content/blog/README.md`, `e2e/browser-journeys.spec.ts`.
- [ ] RED: `public branding` describe — sign-in renders "Sign in to ContextForDev" and no "Vantage"; blog index `metadata.description` contains ContextForDev and no `/vantage/i`; `content/blog/client-zero.mdx` contains no "Vantage".
- [ ] Run → FAIL (h1/description still say Vantage; file lint fails).
- [ ] GREEN: swap the five copy sites + MDX body mentions; content-collections zod default author → "ContextForDev" (config line, verified by inspection + README row); e2e heading pin → "Sign in to ContextForDev".
- [ ] Re-run → PASS (and `test/blog-empty.test.ts`, `test/blog-posts.test.ts`, `test/public-pages.test.ts` stay green). Commit.

### Task 5: `/robots.txt` + `/sitemap.xml`

**Files:** Create `app/robots.txt/route.ts`, `app/sitemap.xml/route.ts`; both consume `lib/site.ts`.
- [ ] RED: two describes — robots: 200 `text/plain`, `Sitemap: <abs>/sitemap.xml`, `Disallow: /api/`, `/workspace`, `/auth/`, explicit `Allow:` for AI crawlers (GPTBot…). Sitemap: 200 `application/xml`, `<urlset`, absolute `<loc>` for `/`, `/blog`, `/pricing`, fixture post; excludes `/sign-in` and `/workspace`; mock `content-collections` with fixture posts (blog-posts.test.ts pattern).
- [ ] Run → FAIL.
- [ ] GREEN: implement both routes (robots adapts the legacy `PRIVATE_PATHS`/`AI_CRAWLERS` lists; sitemap lists `/`, `/blog`, `/pricing`, posts).
- [ ] Re-run → PASS. Commit.

### Task 6: `/llms.txt`

**Files:** Create `app/llms.txt/route.ts`.
- [ ] RED: `describe("/llms.txt")` — 200 `text/plain`, starts `# ContextForDev`, has blockquote summary, states free-pilot invite-only honesty, no "Vantage", and every `](path)` link targets a route the candidate serves (`/`, `/sign-in`, `/pricing`, `/blog`, fixture post, `/blog/rss.xml`).
- [ ] Run → FAIL. GREEN: implement (llmstxt.org layout; copy grounded in `app/page.tsx` + product frame; links only to live routes). Re-run → PASS. Commit.

### Task 7: `/blog/rss.xml`

**Files:** Create `app/blog/rss.xml/route.ts`.
- [ ] RED: `describe("/blog/rss.xml")` — 200 `application/rss+xml`, `<?xml` + `<rss version="2.0"` + one `<channel>`, one `<item>` per published fixture (drafts excluded), title escapes `&`/`<` (fixture "Q&A <test>"), `<guid isPermaLink="true">` absolute URL, `<pubDate>` RFC-822 from post date, no "Vantage".
- [ ] Run → FAIL. GREEN: port legacy route (xml/cdata/rfc822 helpers, candidate `BlogPost` fields, `lastBuildDate` from newest post `date`). Re-run → PASS. Commit.

### Task 8: Live HTTP smoke probes + e2e legacy checks

**Files:** Modify `test/public-route-parity.test.ts` (SMOKE=1 block), `e2e/browser-journeys.spec.ts`.
- [ ] Add `describe.skipIf(!SMOKE)` booting `startPreviewServer()`; probe real statuses: 302+Location for the three redirects, 200 for `/pricing`, `/sign-in`, `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/blog/rss.xml`. AfterAll stops the server.
- [ ] e2e: one test `request.get`s each legacy/public text route and asserts 200/302 (never 404).
- [ ] Verify after `pnpm build`: `SMOKE=1 pnpm exec vitest run test/public-route-parity.test.ts` → PASS; `pnpm exec playwright test` → PASS. Commit.

### Task 9: Full verification, measurements, report

- [ ] `pnpm typecheck` → clean.
- [ ] `pnpm test` (full vitest run) → green (DB files may skip without `TEST_DATABASE_URL`; record counts).
- [ ] `pnpm build` → record bundle bytes delta vs Task 0 baseline.
- [ ] `pnpm test:e2e` (build + playwright; preview is Playwright-managed) → green; confirm no stray preview processes (`pgrep -af "vite preview"`).
- [ ] Commit any remaining changes on `feat/82-public-route-parity`; do not push, do not open a PR.
- [ ] Report via `hc send t1f`: audit table, checks + counts, bundle measurements, out-of-scope Vantage sites left pinned.
