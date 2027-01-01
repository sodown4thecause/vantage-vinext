# OpenNext → vinext migration crosswalk (issue #84)

**Status: offline rehearsal only — no production migration is authorized.** Founder-gated per [cutover runbook](cutover.md). Implementation: `lib/migration/opennext-crosswalk.ts`; tests: `test/opennext-migration-crosswalk.test.ts` (sanitized `.invalid` fixtures, fixed clock). The module imports no database, auth or provider client; it projects a sanitized export into a target snapshot and reports counts, changes, blockers and reconciliation differences. Error messages never contain input values, emails or evidence text; parse failures name the failing record path only (e.g. `documents.0.postedAt`).

Sources compared: `~/work/repos/vantage-opennext/lib/db/schema.ts` (Drizzle, singular `workspace`) vs this checkout's `lib/db/schema.ts` (Drizzle, plural `workspaces`), plus opennext `lib/billing/entitlement.ts` and `lib/auth/server.ts`.

## Identity and sessions

OpenNext identity is **Neon Auth (managed Better Auth)**: users live in `neon_auth.user`, referenced by `workspace.owner_user_id`; the app DB has no user table. Vinext uses **local Better Auth** tables (`user`, `session`, `account`, `verification`). The export contract carries only `id, name, email, emailVerified, image, createdAt, updatedAt` — the shapes match; user IDs are preserved verbatim, and emails are normalized with `trim().toLowerCase()` during projection because Better Auth lowercases the address before every OTP lookup: a mixed-case import would miss the migrated row and strand the user on a fresh duplicate account. Case-insensitive duplicate emails across distinct user IDs are rejected (`email identity conflict`). Strict schemas reject any extra field (a `password` key fails the export), so credentials can never ride along.

**Re-auth decision: every user signs in again (`reauthRequired: true`, always).** The Neon Auth session cookie (`__Secure-neon-auth.session_data`, signed with `NEON_AUTH_COOKIE_SECRET`) is not valid against vinext's Better Auth issuer/secret; sessions are not portable and none are migrated. Users re-enter through vinext's passwordless flow with the same (normalized) email. The projected `emailVerified` preserves the source value as the pre-migration record, but it does not stay false: **Better Auth marks an existing user `emailVerified=true` upon successful OTP re-entry** — the sign-in route promotes unverified users via `revokeUnprovenAccountAccess` (which also strips account links and sessions accrued before email control was proven), and the verify-email route sets it explicitly. Source-unverified emails therefore transition to verified on first sign-in. Expired or malformed cookies fail closed to signed-out (the old app's `safeGetSession` precedent). Acceptance rehearsal: representative old user → same email sign-in → own workspace (same UUID) → correct entitlement; cross-tenant reads must fail (vinext query rules filter `workspaceId`; the crosswalk enforces one workspace per user and rejects cross-tenant records at projection time).

## Schema crosswalk (implemented)

| OpenNext source | Vinext target | Mapping / notes |
| --- | --- | --- |
| `neon_auth.user` (exported fields) | `user` | ID preserved verbatim; email normalized `trim().toLowerCase()` (Better Auth OTP lookup is lowercase); duplicate emails (case-insensitive, across distinct IDs) rejected. |
| `workspace` | `workspaces` + `workspace_members` | UUID preserved; `slug = opennext-<uuid>` (deterministic, unique); projected `plan` is always `free` (free-pilot contract — operator `pro` grants are retained only in `entitlements`); `ownerUserId` → member row `role: owner`, `createdAt` from workspace. Source `ownerUserId` is nullable; the export requires it non-null (ownerless workspaces must be inventoried manually, not dropped). |
| `billing_subscription` | `billing_subscriptions` (real table, #83) | Verbatim incl. `polarCustomerId`, Polar subscription ID and `polarModifiedAt`; `workspaceId` derived from the owner's workspace (cross-tenant rejected). One Polar customer → one user enforced. |
| (derived) | `entitlements` retention record | Exact legacy semantics from `lib/billing/entitlement.ts`: `plan = 'pro'`, status ∈ {active, trialing, past_due}, `endedAt` null or > `asOf`; operator grant = source `workspace.plan = 'pro'`. Computed per workspace owner at a fixed `asOf`. The projection forces every target `workspaces[].plan` to `free`; the operator `pro` grant lives solely in this retention record, never in the runtime plan flag. |
| `document` (sanitized) | `evidence` (real table shape) | `id` = document UUID preserved; `externalId` = document UUID (the `test/rag-golden.test.ts` convention); `source` = platform; `url` = urlCanonical (target `url` is nullable, matching `evidence.url`, so existing evidence rows without URLs remain importable; source `urlCanonical` itself is NOT NULL); `author` = authorRef; `title ?? ""`; `body` = contentMd; `publishedAt` = postedAt; `contentHash` preserved. Matches `evidence_identity_uidx (workspaceId, source, externalId, contentHash)`. `searchVector` is generated; embeddings/chunks re-derived after cutover. |
| `opportunity` | **retention record** `opportunities` (no vinext table) | Queue rows preserved incl. status ∈ {ignore, monitor, opportunity, review} and `clusterKey`; `unique(workspaceId, clusterKey)` enforced. `features` vector omitted (re-derivable ranking detail). |
| `opportunity_evidence` | **retention record** `opportunityEvidence` | Link rows preserved; `unique(opportunityId, documentId)` enforced; link, opportunity and document must share one `workspaceId` (cross-tenant attachment rejected). |

**Stable external IDs:** Polar customer/subscription IDs, workspace UUIDs, document UUIDs (as evidence `id` + `externalId`) and opportunity UUIDs are preserved, so retries and rollback reconciliation join on the same keys. Where a target table does not exist, the record is retained and a blocker is raised instead of inventing a landing spot.

**Blockers reported by the dry-run:** `billing-runtime` (any subscription or operator-pro source workspace — the #83 schema now exists, so this is the unconfigured Polar runtime and the order/webhook history that is not exported) and `opportunity-schema` (any opportunity). Free-pilot data with neither projects cleanly.

## Idempotency, conflicts, isolation

- Identical duplicate rows collapse (counts report input/unique/duplicates); duplicate IDs with differing content are rejected.
- Re-applying with `existing` is a no-op (`unchanged`); unrelated existing rows are preserved (subset exports never delete).
- Divergent existing rows are rejected, including a stale `polarModifiedAt` retry — a newer subscription snapshot is never overwritten.
- Orphan memberships/subscriptions/opportunities/evidence/links, duplicate cluster keys, duplicate document hashes, duplicate link pairs, and cross-tenant evidence links all fail closed.
- `reconcileOpenNextMigration` compares content per key (missing/unexpected/changed), not just totals.

## Gap list (decisions needed before a real apply)

1. **Billing (#83):** #83 landed `billing_subscriptions`, `billing_orders` and `billing_webhook_events` plus the Polar code path, so subscriptions now project into the real `billing_subscriptions` table. The Polar runtime/config and the order/webhook history are still not migrated (history stays in the old DB for rollback reconciliation), so paid launch stays blocked.
2. **Opportunity queue/picks:** no vinext opportunity tables; saved-artifact lanes (`gtm/seo/geo/content`) have no honest opportunity lane. Retention records + `opportunity-schema` blocker until a schema decision lands. `opportunity_pick` (daily ranked shortlist) is regenerable operational output — not migrated.
3. **`saved_artifact` → `saved_artifacts`:** not mapped by this crosswalk. Source rows carry `createdBy`; the target table has no such column. With one workspace per user, ownership is derivable from membership, but per-row saver attribution would be lost — needs an explicit decision before migrating saved artifacts.
4. **Never exported (sanitization contract):** `byokKeys` (encrypted provider keys), scan/digest lease tokens, `budgetUsdMonth`, `laneConsents`, `postingHealth`, digest settings/emails, `activationEmail`; document `metadata`, `rawSnapshotRef`, `sourceId`, embedding fields; opportunity `features`; auth passwords/tokens, `session`/`verification`/`account` rows.
5. **Ownerless workspaces:** source `owner_user_id` is nullable; the export rejects null owners. Inventory and resolve them manually before apply.
6. **Embeddings/chunks:** re-derive post-cutover under the pinned vinext embedding model; evidence identity keys make re-embedding idempotent.

## Rollback compatibility

The crosswalk is a **dry-run projection**: it writes nothing, changes no vinext schema, and creates no resources. A real apply is a separate founder-gated step. Rollback follows the cutover runbook: keep the old Worker/route available, restore it on login/entitlement failures or cross-workspace reads, and reconcile writes since the checkpoint with `reconcileOpenNextMigration` (content-level) plus retained billing/webhook history — never blind-restore over new writes. Old-app Neon Auth sessions remain valid on the old app, so rollback does not strand signed-in users; forward migration forces re-auth as decided above.

## Verification

- `pnpm vitest run test/opennext-migration-crosswalk.test.ts` → 38 passed (identity/IDs, email lowercase normalization, duplicate-retry idempotency, conflict rejection, legacy entitlement matrix, operator grants with free-plan projection, billing subscriptions into the real `billing_subscriptions` table with derived workspace, saved opportunities/evidence incl. null-URL rows, cross-tenant and orphan rejection, reconciliation, path-only parse diagnostics).
- `pnpm typecheck` → pass.
- Full `pnpm vitest run` → 57 files passed / 8 skipped; 391 tests passed / 64 skipped / 0 failed. Skips are the DB lane (`TEST_DATABASE_URL` unset in this worktree — no database is touched by this work) and live smoke (`SMOKE` unset).
- Build time / bundle KiB / staging latency: not measured for this change (offline module, not imported by the Worker entry); marked unknown rather than invented.
