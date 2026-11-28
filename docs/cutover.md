# contextfor.dev cutover runbook

**Status: not cleared for production.** [Cutover readiness issue #82](https://github.com/sodown4thecause/vantage-vinext/issues/82). Liam owns the Cloudflare domain/repo switch. This document is a preflight, not permission to deploy.

## Blockers to clear on staging

- [ ] **Public entry points:** check live/current routes against the pinned vinext candidate, including /, /sign-in, the legacy /auth/sign-up flow, /pricing, /tour, /launch, blog/RSS, /llms.txt, sitemap and search-index metadata. Resolve missing pages with tested parity or intentional redirects, not silent 404s. Validate authenticated journeys separately from public fixture demos. Confirm agent-protocol URLs only if enabled and advertised.
- [ ] **Billing:** this checkout has no /pricing or Polar integration. Live audit displayed $19/month and $48/year; those are observations, not proof of actual charged price or margin. Check live Polar SKUs and net unit costs with real mix and p95 data. Preserve old subscribers' entitlements, match visible price to checkout, prove signed idempotent webhooks/cancel/downgrade, and enforce atomic spend caps. Do not guess a new price or provision SKUs from this app.
- [ ] **Customers and auth:** verify passwordless signup/session/re-entry on staging, dry-run an idempotent OpenNext → vinext mapping for users, projects, paid access, saved data, and externally stable IDs on an isolated sanitized copy. Decide if existing users need to sign in again. Validate counts and no cross-tenant reads; test expired sessions and missed callbacks. No direct production writes from preflight.
- [ ] **Worker config:** record approved Worker/env, runtime/package pins, bindings, secret *names only*, database/region, callback URLs, queues/DLQ, workflows/cron schedules, billing and email endpoints, limits and observability. Compare generated binding types and deployment config. Prove a single scheduler owner, idempotent replay and behavior when a binding/provider is absent. Disable staging paid calls unless separately approved.
- [ ] **QA and rollback rehearsal:** record build SHA, CI, smoke and Workers results, route/status/latency errors plus a representative hosted first scan. Keep previous worker and config available; rehearse rollback on staging; use backwards-compatible schema or a verified tested restoration and reconciliation plan. Record the limits of rollback for jobs/subscriptions/writes after switch. Keep the old Worker available until signed off.

## Billing and migration handoff

OpenNext reference paths: app/pricing/page.tsx, app/api/billing/checkout/route.ts, app/api/billing/portal/route.ts, app/api/webhooks/polar/route.ts, and lib/billing/{products,entitlement,sync,webhook}.ts. The old price text is a label, not the amount Polar necessarily charges; its local product config also contains sandbox placeholders. Do not copy either into the new app as a billing contract. The old entitlement query reads billing_subscription by user and the legacy workspace owner; vinext currently has a workspace plan flag and workspace members, not the same billing tables. Reconcile both before asserting paid customer parity. See [billing #83](https://github.com/sodown4thecause/vantage-vinext/issues/83) and [migration #84](https://github.com/sodown4thecause/vantage-vinext/issues/84).

## Switch window (founder only after the above)

1. Record approved build SHA, maintenance/comms plan, old route/bindings, migration and rollback owners, criteria and timebox; take a tested backup/checkpoint. Pause duplicate scheduled producers during the transition.
2. Apply only approved migration and switch the route. Verify public pages, previous user re-entry, paid access, webhook routing and one queue cycle. Confirm only one active scheduler and watch errors, latency, provider spend and DLQ growth.
3. Roll back on login/entitlement failures, cross-workspace reads, lost writes or duplicated spend/queues: stop new producers, restore old route/config, reconcile writes and webhook deliveries since checkpoint, then test old flows. Do not blindly restore data over new writes.

No Cloudflare, production Neon, or Polar changes were made to write this runbook.
