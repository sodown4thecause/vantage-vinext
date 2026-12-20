# Issue #83: Plan limits and Polar checkout safe for cutover

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make plan definitions, entitlements, signed idempotent Polar webhooks, checkout and atomic spend caps safe to enable — while checkout stays deliberately off by default.

**Architecture:** One pure server plan catalog (`lib/billing/plans.ts`) drives visible prices, checkout product mapping and cap values. A store seam (`BillingStore` + `UsageStore`) has in-memory and Neon implementations. Webhook and checkout logic are pure handlers with injected dependencies so they are tested without live Polar or a database. The Neon migration is pinned unapplied in `drizzle/pending/`.

**Tech Stack:** TypeScript, Hono-free Request/Response handlers, Web Crypto HMAC, Drizzle schema, Vitest.

**Spec:** GitHub issue #83 body (Outcome / Implementation plan / Acceptance and evidence).

## Global Constraints

- No production Polar, Cloudflare, network, secret, or live model changes.
- Checkout must fail closed unless `POLAR_CHECKOUT_ENABLED === "true"` and required Polar config is valid.
- Prices are the existing published labels: $19/month (`1900` cents) and $48/year (`4800` cents). Do not invent prices or provision SKUs.
- Existing `workspaces.plan = 'pro'` operator grants must keep working; legacy live subscriptions grant Pro.
- New schema lives in `drizzle/pending/0009_billing.sql`, not the applied journal.

## Review Focus

- Duplicate/out-of-order webhook deliveries must not change entitlement or double-record orders.
- A mixed charge where one bucket would exceed its cap must consume none of the buckets.
- Concurrent metered charges must never overshoot a cap.
- Pricing copy must not offer checkout when config is incomplete, and displayed price must equal the checkout amount.
- Signature/timestamp verification must fail closed on missing secret, bad signature, or stale replay.

---

### Task 1: Plan catalog and billing configuration

**Files:**
- Create: `lib/billing/plans.ts`
- Test: `test/billing-plans.test.ts`

**Interfaces:**
- Produces: `PlanId`, `MeteredKey`, `LIMIT_KEYS`, `DEFAULT_LIMITS`, `BILLING_PLANS`, `BillingPlan`, `BillingConfig`, `billingServer(env)`, `isConfiguredProductId(id)`, `billingConfig(env)`, `checkoutEnabled(env)`, `visiblePlans(env)`, `planForProduct(productId, env)`.

- [ ] Write failing tests for default limits, product-id validation, sandbox default server, disabled checkout by default/incomplete config, configured visible plans and product mapping.
- [ ] Run `pnpm exec vitest run test/billing-plans.test.ts` and watch it fail.
- [ ] Implement `lib/billing/plans.ts`.
- [ ] Re-run test; commit.

### Task 2: Subscription entitlement store and sync

**Files:**
- Create: `lib/billing/store.ts`, `lib/billing/neon-store.ts`
- Test: `test/billing-entitlement.test.ts`

**Interfaces:**
- Produces: `BillingStore` methods `claimWebhook`, `markWebhookProcessed`, `releaseWebhookClaim`, `upsertSubscription`, `getSubscription`, `listSubscriptions(workspaceId)`, `recordOrder`, `getOrder`; `LiveSubscription`; `effectivePlan(manualPlan, subs, now)`; `syncSubscription(store, subscription, env)`; `memoryBillingStore`; `resetMemoryBillingStore()`; `getBillingStore()`.

- [ ] Write failing tests: Pro when operator plan is pro; Pro for active/trialing/past_due live sub; Free for canceled/revoked or ended sub; cancel-at-period-end stays entitled until ended; older `modified_at` cannot move a row backwards; unknown product grants no Pro.
- [ ] Run test and watch fail.
- [ ] Implement memory store + sync + Neon store (schema tables added in Task 5).
- [ ] Re-run; commit.

### Task 3: Signed idempotent Polar webhook

**Files:**
- Create: `lib/billing/webhook.ts`, `app/api/webhooks/polar/route.ts`
- Test: `test/billing-webhook.test.ts`

**Interfaces:**
- Produces: `signPolarWebhook(secret, id, timestamp, body)` test helper exported for route tests? (pure `verifyStandardWebhook` export), `HANDLED_EVENTS`, `handlePolarWebhook(request, deps)`.
- Consumes: `BillingStore`, `syncSubscription`.

- [ ] Write failing tests: missing secret 503, invalid signature 403, stale timestamp 403, malformed JSON 400, unknown type 202, valid subscription active updates entitlement, duplicate webhook-id processed once, order.paid recorded once, out-of-order modified_at ignored, checkout.updated no-op.
- [ ] Run test and watch fail.
- [ ] Implement Standard Webhooks HMAC verification with Web Crypto, claim/processed idempotency, event handling.
- [ ] Re-run; commit.

### Task 4: Checkout handler and pricing page

**Files:**
- Create: `lib/billing/routes.ts`, `app/api/billing/checkout/route.ts`
- Modify: `app/pricing/page.tsx`
- Test: `test/billing-checkout.test.ts`, extend `test/public-pages.test.ts` or new `test/pricing-page.test.ts`

**Interfaces:**
- Produces: `createCheckout(request, deps)` returning 303 redirect; `PolarCheckoutClient` seam; pricing page renders pilot copy when disabled and plan forms with `$19`/`$48` when enabled/configured.

- [ ] Write failing tests: disabled route does not call Polar and redirects with `checkout_disabled`; unknown plan rejected; configured checkout sends product id/workspace external id and redirects to returned URL; amount mismatch is refused; pricing page pilot copy when disabled and forms/prices when enabled.
- [ ] Run tests and watch fail.
- [ ] Implement checkout handler + route + pricing page mode.
- [ ] Re-run; commit.

### Task 5: Schema and pinned pending migration

**Files:**
- Modify: `lib/db/schema.ts`
- Create: `drizzle/pending/0009_billing.sql`
- Test: `test/billing-schema.test.ts`

**Interfaces:**
- Tables: `billing_subscriptions`, `billing_orders`, `billing_webhook_events`, `workspace_usage`.

- [ ] Write failing schema alignment test: pending SQL creates all tables/columns/indexes and journal does not include `0009`.
- [ ] Run test and watch fail.
- [ ] Add schema tables and pinned SQL.
- [ ] Re-run; commit.

### Task 6: Atomic plan usage caps and paid-call gate

**Files:**
- Create: `lib/billing/usage.ts`, `lib/billing/neon-usage.ts`, `lib/billing/paid-call-gate.ts`
- Modify: `lib/providers/paid-call.ts` (optional `meter` on `PaidCall`)
- Test: `test/billing-usage.test.ts`

**Interfaces:**
- Produces: `UsageStore`, `memoryUsageStore`, `resetMemoryUsageStore`, `getUsageStore`, `consumeCharges(workspaceId, charges, now, deps)`, `PlanLimitError`, `createPlanCallGate`.
- Consumes: `effectivePlan`, `DEFAULT_LIMITS`.

- [ ] Write failing tests: mixed scan/SEO/model charges increment all within cap; one over cap consumes none; daily and monthly periods separate; concurrent charges never exceed cap; paid-call gate denies before work and consumes before running.
- [ ] Run test and watch fail.
- [ ] Implement memory + Neon atomic store and paid-call gate.
- [ ] Re-run; commit.

### Task 7: Docs and full verification

**Files:**
- Create: `docs/billing.md`
- Update: `notes/handoff.md` (local, uncommitted)

- [ ] Document env names, disabled default, pending migration approval, price/cost audit method, and no-production-change stance.
- [ ] Run `pnpm typecheck`, `pnpm test`, and targeted new tests; commit branch.
- [ ] Report verification and unverified gaps.
