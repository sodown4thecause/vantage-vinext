> **Archived reference: not an active plan.** Completed in [PR #116](https://github.com/sodown4thecause/vantage-vinext/pull/116); see the [migration crosswalk](../../migration-opennext-crosswalk.md) for the verified contract, the [current product frame](../../product-frame.md) and the [delivery board](https://github.com/users/sodown4thcause/projects/4).

# Plan: Issue #84 — offline OpenNext → vinext migration crosswalk

Spec: GitHub issue #84 + `docs/cutover.md` free-pilot blocker "Customers and auth (#84)".
Branch: `feat/84-opennext-migration-crosswalk` (worktree `~/work/worktrees/issue-84-migration`).

## Global constraints

- ZERO production DB reads/writes, ZERO Cloudflare/Neon resource changes, ZERO live provider spend.
- Purely offline projection: `lib/migration/opennext-crosswalk.ts` must never import a DB, auth or provider client. Fixtures are sanitized (`.invalid` emails, synthetic UUIDs); secrets/evidence payloads never enter error messages.
- Do not push to main; land changes through a draft PR per `AGENTS.md` (one issue → one branch → one worktree → one draft PR).
- No route changes → `test/fixtures/parity/contracts.json` untouched.

## Task 1 — Repair broken lib, existing tests RED→GREEN

`lib/migration/opennext-crosswalk.ts` currently has `entitlementFor` declared *inside* the `proposed` object literal (invalid syntax). The existing `test/opennext-migration-crosswalk.test.ts` (13 cases) is the failing check.

1. Run `pnpm vitest run test/opennext-migration-crosswalk.test.ts` → expect failure (transform/syntax error).
2. Move `entitlementFor` out of the object literal; keep behavior identical.
3. Re-run → expect 13+ passes. Commit.

## Task 2 — TDD: saved opportunities + evidence coverage

New failing tests first (extend `test/opennext-migration-crosswalk.test.ts`), then implement in `lib/migration/opennext-crosswalk.ts`:

- Source additions (optional, default `[]`): `opportunities` (opportunity queue rows, status enum, clusterKey; `features` omitted), `documents` (sanitized: id, workspaceId, platform, urlCanonical, authorRef, title, postedAt, contentMd, contentHash, collectedAt, createdAt; metadata/rawSnapshotRef/embedding fields omitted), `opportunityEvidence` (id, workspaceId, opportunityId, documentId, createdAt).
- Target additions: `evidence` (real vinext table shape: id = document.id preserved, source = platform, externalId = document.id, url = urlCanonical, author = authorRef, title ?? "", body = contentMd, publishedAt = postedAt, contentHash, createdAt); `opportunities` + `opportunityEvidence` as retention/reconciliation records (no vinext table) → blocker `opportunity-schema` when present.
- Validation: orphan opportunity/evidence/link rejection; unique (workspaceId, clusterKey); unique (workspaceId, source, externalId, contentHash); unique (opportunityId, documentId); cross-tenant link rejection (link/opportunity/document workspace mismatch).
- Idempotency: duplicate-retry no-ops and divergent-row conflict rejection extend to new tables via existing merge/dedupe; reconcile covers new entities.

Verify: targeted vitest RED then GREEN; `pnpm typecheck`. Commit.

## Task 3 — Crosswalk doc

Write `docs/migration-opennext-crosswalk.md`: schema crosswalk table (Neon Auth user → Better Auth user; workspace → workspaces + workspace_members; billing_subscription → retention record; document → evidence; opportunity/links → retention records), gap list (billing tables #83, opportunity queue/picks, saved_artifact createdBy, never-exported fields), session re-auth decision (reauthRequired: true, sessions not portable) and rollback compatibility. Verify facts against both `lib/db/schema.ts` files. Commit.

## Task 4 — Full verification + report

1. `pnpm typecheck`, `pnpm vitest run test/opennext-migration-crosswalk.test.ts`, full `pnpm vitest run` (TEST_DATABASE_URL unset → DB lane skips; record that).
2. Commit any remaining changes; append ≤10 lines to `notes/handoff.md`.
3. Report exact files, schema gaps, outputs via `hc send t1f` (read `hc --skill` first).
