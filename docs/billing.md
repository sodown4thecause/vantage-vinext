# Billing and plan limits (issue #83)

Cutover-safe billing scaffolding. Nothing here changes production Polar, creates
SKUs, or enables paid plans: the free-pilot default keeps checkout off and
`/pricing` unchanged.

## Server plan definition

`lib/billing/plans.ts` is the single source of truth for:

- plan limits (`DEFAULT_LIMITS`: the existing Free/Pro promises, including metered
  buckets `scored_leads_per_day`, `deep_searches_per_month`,
  `seo_credits_per_month`, `seo_questions_per_month`);
- published plan labels and amounts (`pro_monthly` $19 / 1900 cents,
  `pro_yearly` $48 / 4800 cents);
- Polar product mapping from environment variables.

Checkout is deliberately disabled unless **all** of these are set:

| Variable | Meaning |
| --- | --- |
| `POLAR_CHECKOUT_ENABLED` | Exact string `"true"`; any other value stays off |
| `POLAR_ACCESS_TOKEN` | Server-side Polar organization access token |
| `POLAR_WEBHOOK_SECRET` | `whsec_...` Standard Webhooks secret |
| `POLAR_PRODUCT_PRO_MONTHLY` | UUID of the monthly Pro product |
| `POLAR_PRODUCT_PRO_YEARLY` | UUID of the yearly Pro product |
| `POLAR_SERVER` | `"production"` only for production; anything else is sandbox |

Missing or placeholder values fail closed: `/pricing` shows the free-pilot copy
and `POST /api/billing/checkout` redirects with `checkout_disabled` without
calling Polar.

## Checkout and webhooks

- `POST /api/billing/checkout` (`lib/billing/routes.ts`): authenticated by the
  server session; only configured visible plans are accepted; sends the
  workspace id as `external_customer_id`; redirects only when the Polar checkout
  response URL is http(s) and its `amount`/currency match the visible plan
  definition (otherwise `price_mismatch`).
- `POST /api/webhooks/polar` (`lib/billing/webhook.ts`): no session; verifies
  Standard Webhooks HMAC-SHA256 signature over
  `${webhook-id}.${webhook-timestamp}.${body}` with a 5-minute replay window.
  Missing secret returns 503, bad/stale signature 403. Each `webhook-id` is
  claimed and marked processed once; a failed run releases its claim so Polar
  retries. Subscription upserts ignore older `modified_at` values (out-of-order).
  Paid orders are insert-once. `checkout.updated` changes no entitlement.
- Entitlement (`lib/billing/store.ts`): Pro when `workspaces.plan = 'pro'` (an
  operator grant) or a subscription mapped to a configured product has status
  `active`/`trialing`/`past_due` and no past `ended_at`. Cancel-at-period-end
  stays entitled until `ended_at`; unknown products are recorded without a grant.
  Legacy `external_customer_id` values that are user ids fall back to the
  workspace membership lookup.

## Atomic caps before paid calls

`lib/billing/usage.ts` consumes one or more metered buckets against the effective
plan in one operation: if any bucket would exceed its cap, nothing is consumed.
Daily (`scored_leads_per_day`) and monthly buckets use separate periods.
Concurrent charges cannot overshoot. `lib/billing/paid-call-gate.ts` plugs into
the `PaidCallGate` seam and consumes the declared `meter` before the provider
work runs, throwing `PlanLimitError` before any paid call is made.
The Neon path (`neon-usage.ts`) does the mixed-period check and upsert in one SQL
statement because Neon HTTP has no interactive transactions.

## Migration (not applied)

All new tables live in `drizzle/pending/0008_billing.sql` and are **pinned
unapplied** (not in `drizzle/meta/_journal.json`). Tables:
`billing_subscriptions`, `billing_orders`, `billing_webhook_events`,
`workspace_usage`. Liam must approve applying it; then move it to
`drizzle/0008_billing.sql` and add the journal entry in the same change.

## Cutover audit still required on staging

No live Polar sandbox or production calls were made. Before paid launch, verify
with the real dashboard/sandbox: current SKU mappings and actual Polar product
prices match the labels above, sandbox checkout and cancellation round-trip,
existing subscriber entitlements migrated, and measured combined provider cost
p50/p95. `lib/billing/economics.ts` (`seatEconomics`) models monthly and annual
net revenue at measured p50/p95 cost; the $48 annual price is not assumed
unprofitable until measured costs say so.
