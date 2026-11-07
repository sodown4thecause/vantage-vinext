# Vantage (vinext) — Agent Instructions

## What this repo is
A **clean-room rebuild** of `sodown4thecause/vantage` running on **vinext** (Next.js API surface on Vite) targeting **Cloudflare Workers** natively. Production Vantage remains on OpenNext in the main repo and is **untouched by this repo**. Work here never deploys anywhere without Liam.

## Source of truth
- The app to port: `sodown4thecause/vantage` (OpenNext / Next 16.3.8), 22 pages, 39 API routes, all pages dynamic, no `use cache`, no middleware, 3 files use `getCloudflareContext`.
- Read the main repo for code; port features in vertical slices labeled in Issues. Do not copy build/CI configs wholesale — vinext uses `cloudflare.config.ts` and the Cloudflare Vite plugin, not wrangler.toml.

## Scaffold
- Package manager: pnpm.
- Start from a pristine baseline (`create-vinext-app` or `npx vinext init` in an empty tree), then port slice by slice. Issue #1 owns the scaffold; other slices are blocked on it.

## Runtime / config requirements (from prior spikes, do not rediscover these)
- `compatibility_date` >= 2024-11-11 (needed for Sanity's `client.listen()`/`live.events()` and general Workers cache behavior).
- `compatibility_flags`: `nodejs_compat` at minimum; Better Auth/Neon Auth needs AsyncLocalStorage, so confirm `nodejs_als` behavior under it.
- Neon Postgres via `@neondatabase/serverless` (HTTP `neon()` mode preferred; WebSocket mode only where sessions/interactive transactions demand it).
- Neon Auth: managed Better Auth backend runs Neon-side; our side is the client SDK (`@neondatabase/auth`, still 0.x beta) plus auth route handlers. Keep the client on Better Auth 1.7+.
- Sanity blog data: `@sanity/client` is fetch-based and edge-safe; keep all blog code runtime-agnostic (plain client calls, no `getCloudflareContext` inside blog components).

## Hard rules
1. **No deploys.** Never run `@vinext/cloudflare deploy`, `wrangler deploy`, or create/change Cloudflare resources (Workers, KV, R2, queues, workflows, secrets). Builds and local/preview (`vite build`, `vite preview`) are fine.
2. **No Cloudflare/Neon Auth changes without Liam.** Any new binding, resource, secret, or Neon branch/Auth setting is a checkpoint: produce the list and stop.
3. No emails or paid providers: do not set/unset `VANTAGE_PAID_PROVIDERS_ENABLED` or touch Resend/MailerLite credentials. AI/model calls go through the AI workers gateway only if a test demands it, and the tool-spend thinking is: keep it at zero.
4. **Agents draft, Liam posts.** Same Git loop as the main repo: isolated worktree per agent, one slice/issue per agent, branch off `main`, open a PR (draft first so review bots don't burn credits), CI green, then merge autonomously once checks pass. Missing reviews = blocker, never bypass gates.
5. Work must be shippable in slices: after each slice, `pnpm typecheck` and test suite green, build sizes tracked in the PR description (build time, bundle KiB, CPU/latency vs the main repo's staging baseline when measurable).
6. Handoff: commit unshipped work to its branch (no merge if unfinished), append <=10 lines to `notes/handoff.md` (leave uncommitted), stop background servers/watchers, reply with the PR link.

## Measurement discipline
Track against the OpenNext baseline: cold build time, bundle size, cold-start CPU, request latency. Record in the slice PR so Liam gets one table at the end, not prose.

## What "done" means
A parity map: every page/route/job in the main repo either ports cleanly here or has a documented reason (e.g. move background jobs to a small separate Worker). Decisions and gaps go into `notes/handoff.md` and the tracking issue.
