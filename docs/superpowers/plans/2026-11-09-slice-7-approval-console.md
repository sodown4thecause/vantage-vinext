> **Archived reference: not an active plan.** See the [current product frame](../../product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

# Slice 7 approval console (UI/RPC over the durable gate) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a workspace-scoped approval RPC (`GET/POST /api/workspace/approvals`) and an `ApprovalCard` UI in the GTM console, backed by the durable approval gate's decision path (`decideApproval` + `ApprovalStore`). The card is a view; the gate/store remains the authority.

**Architecture:** A service seam `ApprovalsService` mirrors `ScanService`: memory backend → in-memory `ApprovalStore` (with reset for tests); otherwise an unavailable adapter that refuses (503), because the authoritative DO SQLite store is only reachable via a DO binding that is a rule-2 checkpoint (deferred). The routes reuse `authorizeWorkspace`; the actor is the authorized `userId`. The UI is a server-rendered section on `/workspace` with a client `ApprovalCard` that calls the API, matching the `ScanButton` presentational/client split. No Cloudflare/Neon/Auth resource changes; no new dependencies.

**Tech Stack:** TypeScript, Next.js/vinext app router, Tailwind (slate palette), Vitest + React `renderToStaticMarkup`, Zod, existing `@/lib/agents/{approvals,store,types}`.

**Spec:** Issue #20 (Slice 7 hardening), "Before the console exposes sessions" → "Add a workspace-scoped approval UI/RPC surface backed by the durable gate". Related: PR #19 (prototype, fail-closed).

## Global Constraints

- Package manager: pnpm. Gates before PR: `pnpm typecheck && pnpm test && pnpm build` (all green).
- Tests run with `VANTAGE_BACKEND=memory`; reset stores in `beforeEach` (see `test/workspace-page.test.ts`).
- No Cloudflare/Neon/Auth/third-party resource changes; no new dependencies; no emails/paid providers.
- Authorization via `authorizeWorkspace(workspaceId, req)`; memory backend authorizes only `DEV_WORKSPACE_ID`.
- Response conventions: 400 `invalid_request`, auth status + `{error:"forbidden"}`, 404 `{error:"not found"}` for unknown/foreign, 409 for consumed, 500 `{error:"request_failed"}` (or scan-style message) on unexpected.
- A11y: focus-visible rings, `aria-busy`, `role="alert"` for errors, text labels (no color-only state), responsive stack, no layout shift (placeholder in `loading.tsx`).
- ApprovalCard is a view, not the authority: decisions go through the API → `decideApproval`.

## Review Focus

Inputs/failure modes most likely to bite a person using this UI, in priority order:

1. **Cross-tenant approval id** — a caller in workspace B deciding an approval id that belongs to workspace A must be 404 and must not leak existence. (Pinned in route tests.)
2. **Consumed approval re-decide** — clicking approve twice (or retrying a consumed one) must 409 and never re-run work. (Pinned in service + route tests.)
3. **Stale list / double submit** — rapid double-click on Approve must not double-spend; button disabled while sending. (Pinned in card tests.)
4. **Unauthorized workspace** — unauthenticated or wrong-workspace caller gets 401/403 before any list/decide. (Pinned in route tests.)
5. **Empty / unavailable backend** — empty approvals renders a stable empty state; unavailable backend degrades gracefully without blanking the console. (Pinned in page tests.)

---

## File Structure

- Create: `lib/approvals/types.ts` — `ApprovalView`, `ApprovalDecision`, `ApprovalServiceError`.
- Create: `lib/approvals/memory-service.ts` — `MemoryApprovalsService`, `getMemoryApprovalStore`, `resetMemoryApprovalsStore`, `unavailableApprovalsService`.
- Create: `lib/approvals/service.ts` — `ApprovalsService` interface + `getApprovalsService()`.
- Create: `app/api/workspace/approvals/route.ts` — GET list.
- Create: `app/api/workspace/approvals/[id]/route.ts` — POST decide.
- Create: `components/approval-card.tsx` — `ApprovalCardView` + client `ApprovalCard`.
- Modify: `app/workspace/page.tsx` — fetch approvals in `Promise.allSettled`, render "Approvals" section.
- Modify: `app/workspace/loading.tsx` — add approvals placeholder.
- Create: `test/approval-service.test.ts`, `test/approval-routes.test.ts`, `test/approval-card.test.ts`.
- Modify: `test/workspace-page.test.ts` — add approvals section assertions (append).

---

### Task 1: Approvals service (data edge over the durable gate)

**Files:**
- Create: `lib/approvals/types.ts`
- Create: `lib/approvals/memory-service.ts`
- Create: `lib/approvals/service.ts`
- Test: `test/approval-service.test.ts`

**Interfaces:**
- Consumes: `ApprovalRecord`, `ApprovalStore`, `InMemoryApprovalStore`, `requestApproval`, `decideApproval` from `@/lib/agents/{types,store,approvals}`; `CostContext` from `@/lib/costs/meter`.
- Produces: `ApprovalsService { list(workspaceId): Promise<ApprovalView[]>; decide(workspaceId, id, decision, actor): Promise<ApprovalView> }`; `getApprovalsService()`; `ApprovalServiceError { code: "not_found"|"conflict"|"forbidden"|"invalid"|"unavailable" }`; `ApprovalView`; `ApprovalDecision`; `resetMemoryApprovalsStore()`; `getMemoryApprovalStore()`.

- [ ] **Step 1: Write the failing test** in `test/approval-service.test.ts` covering: empty list; list filtered by workspace (foreign excluded); newest-first by `requestedAt`; `decide` approve → status `approved`, actor recorded; deny → `denied`; unknown id → throws `ApprovalServiceError` code `not_found`; foreign-workspace id → `not_found`; consumed approval → `conflict`; `resetMemoryApprovalsStore` clears state. Seed approvals via `getMemoryApprovalStore()` + `requestApproval`.

- [ ] **Step 2: Run test to verify it fails** — `pnpm vitest run test/approval-service.test.ts`. Expected: module not found.

- [ ] **Step 3: Implement** `lib/approvals/types.ts`, `lib/approvals/memory-service.ts`, `lib/approvals/service.ts`.
  - `ApprovalView`: `{ id, provider, action, estimateUsd, status, requestedAt, decidedAt?, actor?, sourceKey }` (sourceKey from `context.sourceKey`).
  - `MemoryApprovalsService` wraps an `InMemoryApprovalStore`; `list` filters `record.context.workspaceId === workspaceId`, sorts by `requestedAt` desc; `decide` loads record, throws `not_found` if missing or workspace mismatch, calls `decideApproval`, catches its "already consumed" throw → `conflict`, maps result to view. Approved/denied records re-decided: `decideApproval` already throws on consumed; for approved→denied or denied→approved, allow (it overwrites status) — matches existing `decideApproval` behavior.
  - `getApprovalsService()`: memory backend → `new MemoryApprovalsService(getMemoryApprovalStore())`; else `unavailableApprovalsService` whose methods throw `unavailable`.
  - Export `resetMemoryApprovalsStore()` resetting the module singleton.

- [ ] **Step 4: Run test to verify it passes** — `pnpm vitest run test/approval-service.test.ts`.

- [ ] **Step 5: Commit** — `git add lib/approvals test/approval-service.test.ts && git commit -m "feat(approvals): add workspace-scoped approval service seam"`.

---

### Task 2: GET /api/workspace/approvals

**Files:**
- Create: `app/api/workspace/approvals/route.ts`
- Test: `test/approval-routes.test.ts` (GET cases)

**Interfaces:**
- Consumes: `getApprovalsService`, `authorizeWorkspace`, `ApprovalServiceError`.
- Produces: `GET(req)` → 200 `{ approvals: ApprovalView[] }` | 400 `{error:"invalid_request"}` | auth status `{error:"forbidden"}` | 503 `{error:"approvals unavailable"}` | 500 `{error:"request_failed"}`.

- [ ] **Step 1: Write the failing test** — GET: 400 for missing/invalid `workspaceId`; 403 for inaccessible workspace; 200 empty list; 200 seeded list with correct shape; unavailable backend → 503 (set `VANTAGE_BACKEND` unset in that case). Follow `test/artifacts-route.test.ts` style.

- [ ] **Step 2: Run test to verify it fails.**

- [ ] **Step 3: Implement** GET handler following `app/api/workspace/artifacts/route.ts` conventions; catch `ApprovalServiceError` code `unavailable` → 503, others → 500.

- [ ] **Step 4: Run test to verify it passes.**

- [ ] **Step 5: Commit** — `git commit -m "feat(approvals): add GET /api/workspace/approvals route"`.

---

### Task 3: POST /api/workspace/approvals/[id] (decide)

**Files:**
- Create: `app/api/workspace/approvals/[id]/route.ts`
- Test: `test/approval-routes.test.ts` (POST cases, append)

**Interfaces:**
- Consumes: `getApprovalsService`, `authorizeWorkspace`, `ApprovalServiceError`, body `{ workspaceId: uuid, decision: "approve"|"deny" }`.
- Produces: `POST(req, {params})` → 200 `{ approval: ApprovalView }` | 400 invalid | 401/403 forbidden | 404 not found/foreign | 409 conflict | 503 unavailable | 500.

- [ ] **Step 1: Write the failing test** — POST: 400 invalid body/id; 403 inaccessible workspace; 404 unknown id; 404 foreign-workspace id (cross-tenant); 200 approve → approved + actor; 200 deny → denied; 409 on re-decide of consumed; actor is `dev-user` in memory mode.

- [ ] **Step 2: Run test to verify it fails.**

- [ ] **Step 3: Implement** — validate `params.id` as non-empty string + body schema; authorize; call `service.decide`; map `ApprovalServiceError` codes to 404/409/400/503.

- [ ] **Step 4: Run test to verify it passes.**

- [ ] **Step 5: Commit** — `git commit -m "feat(approvals): add POST /api/workspace/approvals/[id] decide route"`.

---

### Task 4: ApprovalCard component (view + client actions)

**Files:**
- Create: `components/approval-card.tsx`
- Test: `test/approval-card.test.ts`

**Interfaces:**
- Consumes: `ApprovalView`, `ApprovalDecision`.
- Produces: `ApprovalCardView({ approval, state, onApprove, onDeny })` (pure, testable) and `ApprovalCard({ approval, workspaceId })` (client, manages state + fetch to POST route).

- [ ] **Step 1: Write the failing test** — `ApprovalCardView`: renders provider/action, estimate (`$0.0200`), requested time, status text; pending shows Approve/Deny buttons; decided (approved/denied/consumed) hides buttons and shows status + actor; `state="sending"` disables buttons + `aria-busy="true"`; `state="error"` shows `role="alert"` message; focus-visible ring classes present.

- [ ] **Step 2: Run test to verify it fails.**

- [ ] **Step 3: Implement** following `ScanButton` split. `ApprovalCardView` is pure; `ApprovalCard` ("use client") holds `state`, calls `fetch("/api/workspace/approvals/"+id, {method:"POST", body:{workspaceId, decision}})`, reloads on success, error on failure. Tailwind slate palette, responsive stack (`flex-col sm:flex-row`), `aria-live="polite"` region for result.

- [ ] **Step 4: Run test to verify it passes.**

- [ ] **Step 5: Commit** — `git commit -m "feat(approvals): add ApprovalCard view component"`.

---

### Task 5: Wire approvals into the GTM console

**Files:**
- Modify: `app/workspace/page.tsx`
- Modify: `app/workspace/loading.tsx`

**Interfaces:**
- Consumes: `getApprovalsService`, `ApprovalView`, `ApprovalCard`, `authorizeWorkspace` (already).
- Produces: Approvals section (heading "Approvals", empty state "No pending approvals.", degradation alert) in the page; matching placeholder in loading.tsx.

- [ ] **Step 1: Write the failing test** — append to `test/workspace-page.test.ts`: page renders "Approvals" heading; empty state text; seeded approval renders its provider/action; unavailable backend still renders the page (degradation message) — set `VANTAGE_BACKEND` to a non-memory value and assert "Approvals" + "unavailable" text.

- [ ] **Step 2: Run test to verify it fails.**

- [ ] **Step 3: Implement** — add `approvalsResult` to the existing `Promise.allSettled`; render section after First scan, before Saved items; loading.tsx add a skeleton block.

- [ ] **Step 4: Run test to verify it passes.**

- [ ] **Step 5: Commit** — `git commit -m "feat(workspace): wire approvals into GTM console"`.

---

### Task 6: Full verification + PR

- [ ] **Step 1: Run `pnpm typecheck`** — expect clean.
- [ ] **Step 2: Run `pnpm test`** — expect all pass (count should increase by new tests).
- [ ] **Step 3: Run `pnpm build`** — expect success; record bundle sizes in PR.
- [ ] **Step 4: Open draft PR** against `main` from `opencode/ui-approval-slice7`, body referencing Issue #20, listing the deferred DO-binding checkpoint and the test counts.
- [ ] **Step 5: Append ≤10 lines to `notes/handoff.md`** (uncommitted), stop servers.

---

## Self-review checklist (run before execution)

1. Spec coverage: Issue #20 UI/RPC bullet covered (Tasks 1–5). The other #20 bullets (queue entrypoint, cursors, replay, duplicate guard, agent handoffs, digest windows, reply policy, session auth, spend separation) are **not** in scope of this UI slice and remain tracked by #20; reply policy already shipped in #40.
2. Step scan: each step has a checkable result; no "handle edge cases" placeholders; bodies omitted where signature+test determine them.
3. Type consistency: `ApprovalView`, `ApprovalDecision`, `ApprovalServiceError` (codes `not_found`/`conflict`/`forbidden`/`invalid`/`unavailable`) used consistently across tasks 1–3; `getApprovalsService`/`resetMemoryApprovalsStore`/`getMemoryApprovalStore` consistent.
4. Review Focus: each of the 5 items has a pinned test (Tasks 2,3,4,5).
5. Proportion: plan is ~2x the spec's UI bullet; acceptable for a multi-file slice with TDD.
