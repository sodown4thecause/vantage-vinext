# contextfor.dev cutover runbook

**Status: not cleared for production.** [Cutover readiness issue #82](https://github.com/sodown4thecause/vantage-vinext/issues/82). Liam owns the Cloudflare domain/repo switch. This document is a preflight, not permission to deploy.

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

## Paid-only blocker (#83)

- [ ] **Billing (paid launch only):** validate the pinned candidate against #83; this is not a free-pilot sign-off gate. Live audit displayed $19/month and $48/year; those are observations, not proof of actual charged price or margin. Check live Polar SKUs and net unit costs with real mix and p95 data. Preserve old subscribers' entitlements, match visible price to checkout, prove signed idempotent webhooks/cancel/downgrade, and enforce atomic spend caps. Do not guess a new price or provision SKUs from this app.

## Billing and migration handoff

OpenNext reference paths: app/pricing/page.tsx, app/api/billing/checkout/route.ts, app/api/billing/portal/route.ts, app/api/webhooks/polar/route.ts, and lib/billing/{products,entitlement,sync,webhook}.ts. The old price text is a label, not the amount Polar necessarily charges; its local product config also contains sandbox placeholders. Do not copy either into the new app as a billing contract. The old entitlement query reads billing_subscription by user and the legacy workspace owner; vinext currently has a workspace plan flag and workspace members, not the same billing tables. Reconcile both before asserting paid customer parity. See [billing #83](https://github.com/sodown4thecause/vantage-vinext/issues/83) and [migration #84](https://github.com/sodown4thecause/vantage-vinext/issues/84).

## Switch window (founder only after the applicable gates)

1. Record approved build SHA, maintenance/comms plan, old route/bindings, migration and rollback owners, criteria and timebox; take a tested backup/checkpoint. Pause duplicate scheduled producers during the transition.
2. Apply only approved migration and switch the route. Verify public pages, previous user re-entry and one queue cycle. For the free pilot, verify checkout and paid CTAs remain off; verify paid access and webhook routing only for a separately approved paid launch. Confirm only one active scheduler and watch errors, latency, provider spend and DLQ growth.
3. Roll back on login/entitlement failures, cross-workspace reads, lost writes or duplicated spend/queues: stop new producers, restore old route/config, reconcile writes and webhook deliveries since checkpoint, then test old flows. Do not blindly restore data over new writes.

No Cloudflare, production Neon, or Polar changes were made to write this runbook.
