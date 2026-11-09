# vantage-vinext

Clean-room **vinext** (Next.js API surface on Vite) rebuild of Vantage targeting **Cloudflare Workers** natively. It runs in parallel to `sodown4thecause/vantage` (OpenNext / Next 16.3.8); that repo keeps production and is untouched by this one.

Read `AGENTS.md` before doing anything here. Short version: staging-only deploys under Liam's standing permission after the initial resource-list approval; no production deploys or Cloudflare/Neon Auth changes without explicit approval, one agent per slice issue, PR-driven Git loop, measure everything against the OpenNext baseline.

Read `docs/product-frame.md` too — it is the product story (the GTM workspace for dev tools: four AI-agentic tabs — GTM, SEO, GEO, Content — ranking signals, morning digest, paid-call approvals) that the port has to deliver.

## Decisions (7-8 Nov, Liam)
- **Deploy approval mode B (8 Nov):** standing permission covers only `vantage-vinext-staging`, after its initial resource list is approved. Production deploys and any unlisted resources or new paid-resource types still require explicit approval. See AGENTS.md rules 1-2.
- **Workers Paid plan is available and features are approved.** Durable Objects, Queues, Workflows, cron triggers and the like are first-choice, not fallbacks. Resource creation (bindings, queues, DO classes, secrets) is still listed in the slice PR before it happens — approval to *use* is not approval to skip the checkpoint list (AGENTS.md rule 2).
- **Blog is in-repo MDX content collections**, replacing the Sanity plan. No external CMS, no Sanity env/credentials. Blog code stays runtime-agnostic anyway (no `getCloudflareContext` inside blog components).
- **Neon stays.** Free-tier usage is fine; Neon Paid upgrades or new branches are still routed through rule 2.
- **Agent engine is Pi Durable (`PiHarness`, Agents SDK >= 0.33 / Pi 1.5).** Durable turn loops in Durable Objects; approvals stay in our runtime (see AGENTS.md architecture section). AI SDK `createAI` is the fallback.
- **DataForSEO via Pi's MCP code-mode adapter with a tiered decision router** — precomputed task-template → endpoint mapping first (no model call), embedding shortlist + small decision model for novel cases; paid calls gated behind the approval runtime with a cost estimate.

## Slice board

| # | Slice | Owner |
|---|-------|-------|
| 1 | Scaffold: pristine create-vinext-app baseline + CI (typecheck/tests/build) | first agent in |
| 2 | Port App Router pages + API routes (22 pages, 39 routes) | after #1 |
| 3 | Neon Postgres + Neon Auth wiring (`nodejs_compat`/ALS flags, staging/dev branch) | after #1 |
| 4 | Background jobs parity: scheduled jobs, queues, scan workflow — use Workers Paid features natively (Durable Objects, Queues, Workflows, cron); separate small Worker only as documented fallback | after #1 |
| 5 | Blog pipeline: in-repo MDX content collections (no external CMS; empty content is fine) | after #1 |
| 9 | Agent surfaces: `auth.md` signup, installable skills, MCP tools (+ thin CLI later) | after #8 |
| 10 | Source adapters: Firecrawl dev/AI-forum/subreddit sweep, X ladder (Scavio free tier primary, no official API) | after #1 |
| 6 | Parity map + measurement report vs OpenNext baseline | last |

## Status
- [x] Repo created with AGENTS.md spec
- [x] Scaffold merged (PR #11) — vinext baseline, CI green
- [x] ADR + design docs merged (PR #12, #34, #36) — `docs/adr/agentic-workspace.md`, D1–D9
- [x] Slice 2 — pages + API routes: home, blog, workspace console, artifacts, interview (PRs #33, #37, #41, #44)
- [x] Slice 3 — Neon schema/migrations, human sign-in, agent OAuth 2.1, hybrid retrieval (PR #42)
- [x] Slice 4 — hourly cron + scan queue + durable scan workflow (PR #57)
- [x] Slice 5 — in-repo MDX blog pipeline (PR #18)
- [x] Slice 7 — workspace-scoped approvals + ApprovalCard console (PRs #55, #58, #59)
- [x] Parity map + measurement report delivered — [`docs/parity.md`](docs/parity.md) (issue #6)
- [ ] Slice 9 (agent surfaces: skills + MCP tools), Slice 10 (remaining source adapters), #15 PostHog, #17 DO test lane, #35 Directus spike

## Architecture: agentic workspace (7 Nov)
This rebuild is an **agentic workspace**, not an app with AI features: every product feature first exists as a named `Agent` (Cloudflare Agents SDK Durable Object), the UI is a console over live agents, and one orchestrator drives feature agents via agents-as-tools. Full spec: `AGENTS.md` (Architecture intent) + issue #8. Porting rule: every slice PR names its owning Agent class or it does not merge.

| # | Slice | Owner |
|---|-------|-------|
| 8 | Agentic workspace ADR + agent registry (write first, alongside #1) | any agent, now |
| 9 | Agent surfaces: `auth.md` signup, installable skills, MCP tools (+ thin CLI later) | after #8 |
| 10 | Source adapters: Firecrawl dev/AI-forum/subreddit sweep, X ladder (Scavio free tier primary, no official API) | after #1 |
| 1 | Scaffold: pristine create-vinext-app baseline + CI (typecheck/tests/build) | first agent in |
| 2 | Port App Router pages + API routes (22 pages, 39 routes) | after #1 |
| 3 | Neon Postgres + Neon Auth wiring (`nodejs_compat`/ALS flags, staging/dev branch) | after #1 |
| 4 | Background jobs parity: scheduled jobs, queues, scan workflow — use Workers Paid features natively (Durable Objects, Queues, Workflows, cron); separate small Worker only as documented fallback | after #1 |
| 5 | Blog pipeline: in-repo MDX content collections; drafts ship as agents for Liam to post | after #1 |
| 7 | Agent layer: scan agent as Durable Object (AI SDK 7 via `createAI`, durable approvals) | after #1 |
| 6 | Parity map + measurement report vs OpenNext baseline | last |
