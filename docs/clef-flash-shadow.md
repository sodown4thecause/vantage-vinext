# Clef Flash shadow experiment (#146)

Status: offline experiment only. No Cloudflare binding, gateway resource, model
call, queue change, deployment or spend is enabled by this module.

## What runs today

`lib/gate/clef-flash-shadow.ts` is a pure module for trying
`@cf/cloudflare/clef-flash` as a `ResidualGateJudge` on the ambiguous residual:

- Clear structural rules stay in code. HN is research/links-only, and solved
  flair, OP-confirmed resolution, unavailable OPs and stale threads never reach
  the model.
- The injected `ClefFlashAdapter` receives a sanitized `ClefFlashProjection`:
  bounded title/body, bounded permitted discussion from the same workspace, and
  bounded founder capabilities from the same workspace. Author identity,
  engagement metrics, thread/community ids, flair, age and other nonessential
  metadata are never projected.
- The adapter returns exactly one typed choice: `surface` or one of the four
  `SKIP_REASONS`. Rationale is built in code from that choice.
- Missing workspace founder context downgrades any proposed skip to a fail-closed
  surface, so missing context is never a confident skip.
- `evaluateClefFlashShadow` always runs `mode: "shadow"`. The visible result is
  unchanged; the would-be decision is `shadowDecision`. The existing exploration
  slice in `evaluateAbstentionGate` is untouched and enforcement stays off.
- Timeout, invalid adapter output, adapter throw and thread load failure remain
  `gateStatus: "error"` with `errorReason`; they are never reported as skips.
- `compareRulesOnlyVsClefFlash` runs rules-only and rules+Flash on identical
  fixtures and reports false skips / false surfaces per platform (using
  `shadowDecision`, not the visible result), with errors counted separately.

Discrimination checks in `test/clef-flash-shadow.test.ts` cover resolved threads
with a new follow-up, rants with a real request, already answered posts, prompt
injection, cross-workspace context, missing evidence, missing context, HN,
deterministic decisions, timeout, invalid result and load failure.

## Future Workers AI Gateway path

When Liam approves a capped live test, wire the Workers AI Gateway behind
`createDurableApprovalGate` and `runGatedClefFlash` in
`lib/gate/clef-flash-gateway.ts`:

```ts
const gate = createDurableApprovalGate({
  store: new InMemoryApprovalStore(), // or the durable approval store
  operationId,
});

const { value, reconciliation } = await runGatedClefFlash({
  gate,
  workspaceId,
  operationId,
  estimateUsd,
  budgetCapUsd,
  invoke: async () => {
    // Future Workers AI Gateway call for @cf/cloudflare/clef-flash.
    // No binding exists in this change.
    return { value: choice, costUsd };
  },
});
```

The future adapter must satisfy:

1. **Explicit gate**: a missing gate is rejected before any work runs. There is
   no fallback to an ungated paid-call path.
2. **Operation id / idempotency**: `operationId` is required and recorded on the
   consumed approval as its idempotency key. A consumed approval (duplicate
   spend/crash replay) is rejected by the durable gate.
3. **Approval**: the first attempt records a `pending` approval and denies;
   pending or denied approvals never invoke the gateway.
4. **Budget cap**: an estimate above `budgetCapUsd` is rejected before an
   approval is created. The settled cost above the cap is flagged in
   `reconciliation.withinBudget` rather than silently accepted.
5. **Cost reconciliation**: `reconciliation` reports operation id, workspace id,
   estimate, actual cost, budget cap, variance and `withinBudget`. Persisting
   this report to the ledger/Neon is a future step and is not implemented here.

Tests in `test/clef-flash-gateway.test.ts` prove missing gate, pending approval,
denied approval, duplicate spend, budget-cap rejection, operation-id recording
and cost reconciliation using the in-memory approval store and a mocked gateway
invocation.
