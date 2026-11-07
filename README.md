# vantage-vinext

Clean-room **vinext** (Next.js API surface on Vite) rebuild of Vantage targeting **Cloudflare Workers** natively. It runs in parallel to `sodown4thecause/vantage` (OpenNext / Next 16.3.8); that repo keeps production and is untouched by this one.

Read `AGENTS.md` before doing anything here. Short version: no deploys, no Cloudflare or Neon Auth changes without Liam, one agent per slice issue, PR-driven Git loop, measure everything against the OpenNext baseline.

## Slice board

| # | Slice | Owner |
|---|-------|-------|
| 1 | Scaffold: pristine create-vinext-app baseline + CI (typecheck/tests/build) | first agent in |
| 2 | Port App Router pages + API routes (22 pages, 39 routes) | after #1 |
| 3 | Neon Postgres + Neon Auth wiring (`nodejs_compat`/ALS flags, staging/dev branch) | after #1 |
| 4 | Background jobs parity: scheduled jobs, queues, scan workflow (or separate small Worker) | after #1 |
| 5 | Blog pipeline on Sanity (runtime-agnostic, empty content is fine) | after #1 |
| 6 | Parity map + measurement report vs OpenNext baseline | last |

## Status
- [x] Repo created with AGENTS.md spec
- [ ] Scaffold merged
- [ ] Slices 2-5 landed
- [ ] Parity report delivered to Liam
