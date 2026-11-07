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
- An up-to-date `compatibility_date` (current when scaffolding — don't pin to an old spike-era value). This was originally driven by Sanity's `client.listen()`; that dependency is gone now, but current dates are still required to get `nodejs_compat` v2 behavior (that's what AsyncLocalStorage support rides on).
- `compatibility_flags`: `nodejs_compat` at minimum; Better Auth/Neon Auth needs AsyncLocalStorage, so confirm `nodejs_als` behavior under it.
- Neon Postgres via `@neondatabase/serverless` (HTTP `neon()` mode preferred; WebSocket mode only where sessions/interactive transactions demand it).
- Neon Auth: managed Better Auth backend runs Neon-side; our side is the client SDK (`@neondatabase/auth`, still 0.x beta) plus auth route handlers. Keep the client on Better Auth 1.7+.
- Blog content: **in-repo MDX content collections** (Liam, 7 Nov — replaces Sanity). Use `@content-collections/mdx` or vinext's built-in content loader, wired in `vite.config` even before the port. No external CMS, no env vars, keep blog code runtime-agnostic anyway (no `getCloudflareContext` inside blog components). Empty-state rendering must not crash the build — carry over the empty-content test requirement from issue #5.

## Hard rules
1. **No deploys.** Never run `@vinext/cloudflare deploy`, `wrangler deploy`, or create/change Cloudflare resources (Workers, KV, R2, queues, workflows, secrets). Builds and local/preview (`vite build`, `vite preview`) are fine.
2. **No Cloudflare/Neon Auth changes without Liam.** Any new binding, resource, secret, or Neon branch/Auth setting is a checkpoint: produce the list and stop. (Liam has pre-approved the *category*: Workers Paid plan — Durable Objects, Queues, Workflows, cron triggers — and Neon free-tier usage. That's authorization to use these features per slice, not to skip listing what each slice creates.)
3. No emails or paid providers: do not set/unset `VANTAGE_PAID_PROVIDERS_ENABLED` or touch Resend/MailerLite credentials. AI/model calls go through the AI workers gateway only if a test demands it, and the tool-spend thinking is: keep it at zero.
4. **Agents draft, Liam posts.** Same Git loop as the main repo: isolated worktree per agent, one slice/issue per agent, branch off `main`, open a PR (draft first so review bots don't burn credits), CI green, then merge autonomously once checks pass. Missing reviews = blocker, never bypass gates.
5. Work must be shippable in slices: after each slice, `pnpm typecheck` and test suite green, build sizes tracked in the PR description (build time, bundle KiB, CPU/latency vs the main repo's staging baseline when measurable).
6. Handoff: commit unshipped work to its branch (no merge if unfinished), append <=10 lines to `notes/handoff.md` (leave uncommitted), stop background servers/watchers, reply with the PR link.

## Measurement discipline
Track against the OpenNext baseline: cold build time, bundle size, cold-start CPU, request latency. Record in the slice PR so Liam gets one table at the end, not prose.

## What "done" means
A parity map: every page/route/job in the main repo either ports cleanly here or has a documented reason (e.g. move background jobs to a small separate Worker). Decisions and gaps go into `notes/handoff.md` and the tracking issue.

## Architecture intent: an agentic workspace, not an app with AI features
Liam's directive (7 Nov): every product feature first exists as an agent. The UI is a workspace console over live agents, not a marketing site with AI widgets.

- **Every feature is an agent.** A Cloudflare Agents SDK `Agent` (Durable Object) with its own state, SQLite storage, schedule, tools, and resumable runs: scan/research agent, blog-draft agent, outreach agent, onboarding agent, etc. When porting a feature in a slice, name its owning Agent class in the PR. No feature slice merges without an agent owning it.
- **One orchestrator, agents-as-tools.** A foreground orchestrator agent drives feature agents through the agents-as-tools / sub-agents pattern with streaming child timelines; long scans are detached background runs with durable milestones and live progress.
- **Channels, not screens.** Feature agents are reachable from chat (`useAgent`/`useAgentChat`), webhooks, and MCP/WebMCP surfaces so Liam's fleet (CLI agents, phone) can drive the same agents directly.
- **Agent engine = Pi Durable via `PiHarness` (Liam, 7 Nov).** Agents SDK >= 0.33 (Pi 1.5) runs each feature agent's turn loop inside its Durable Object: durable `submit()`/`wait()` with idempotent `operationId`, alarm-based wake-up, crash/eviction/full-recall recovery from the last checkpoint, WebSocket session streaming via `session.watch()` + `@earendil-works/chord`. One DO per conversation with the root session. Pin one `agents` release against one Pi minor; deploys roll forward only (a Pi 1.5 conversation is unreadable on a 1.4 rollback). AI SDK `createAI` stays available as fallback, not the headline. Known limit: Pi Durable has **no approvals step**, so all gating stays in our code (next bullet).
- **DataForSEO goes through the MCP code-mode adapter with a classifier/executor pair (Liam, 7 Nov).** The DataForSEO catalog is ~100 endpoints; do not register them as one-tool-per-endpoint. Use Pi's code-mode pattern: a searchable tool registry (`search` + `describe` over endpoint schemas) plus a sandboxed JS executor. A **classifier** step maps the user's need to endpoint families (keyword research, backlinks/referring domains, AI-visibility scrapers like ChatGPT/AI Overviews), the **executor** calls those endpoints in code and returns filtered results. Both run inside the owning agent's Pi session. Every pay-per-call route is durably gated: the classifier proposes with an estimated tool spend, approval happens in our runtime (Cloudflare durable approvals), only then does the executor run. Free/un-metered reads can run ungated.
- **Every ship-step is durably gated.** Emails, paid providers, publishing: route through Cloudflare's durable approval runtime / human-in-the-loop per the "agents draft, Liam posts" rule.
- See issue #8 (agentic workspace ADR + agent registry) for the decision record this expands into.
