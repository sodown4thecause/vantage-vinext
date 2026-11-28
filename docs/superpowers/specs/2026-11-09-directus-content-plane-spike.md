> **Archived reference: not an active plan.** See the [current product frame](../../product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

# Directus content plane spike (D8) — 2026-11-09

**Issue:** `vantage-vinext-l2p` · **Branch:** `spike/content-plane-directus`  
**Design:** `docs/superpowers/specs/2026-11-09-data-rag-auth-design.md` (D8)  
**Status:** spike complete, local-only. **No Cloudflare, Neon, auth, container-host, DNS, or third-party resources created.** Everything below that requires a real resource is a checkpoint list for Liam.

## Goal

Prove Directus v11.12+ can sit over the Neon schema without exposing tenant tables, and produce the exact resource list for Liam's checkpoint. D8 boundary:

- **Allowed:** `site_content`, `changelog_entries`, `docs_pages`, `email_templates`, `artifact_templates`, `media_files`.
- **Denied (must be invisible):** `workspaces`, `workspace_members`, `users`, `evidence`, `chunks`, `artifacts`, `citations`, `credentials`, `oauth_clients`, `oauth_grants`, `approvals`, `usage`, `runs`.
- **Enforcement:** dedicated Postgres role with no privileges on denied tables; `test/content-plane.allowlist.test.ts` fails if a denied table appears in the Directus schema snapshot or if a Worker route imports a Directus client; no public route to the instance.

## What was tested (local, disposable)

- `postgres:16-alpine` + `directus/directus:11.17.4` (v11.17.4; v11.12+ satisfies D8; 12.6.1 is current upstream — version pin is a checkpoint item).
- Database `vantage`, role `directus_editor` (LOGIN), Directus configured with `DB_CLIENT=pg`.
- Allowed tables created in `public` with `SELECT, INSERT, UPDATE, DELETE` granted to `directus_editor`.
- Denied tenant tables created with the D8 names/shapes (spike used `real[]` for `chunks.embedding` because the local image lacked `pgvector`; production keeps `vector(768)` in the tenant schema).
- Directus bootstrapped, admin authenticated, REST `/collections`, `/items/*`, and `/schema/snapshot` inspected.

Local containers were removed after evidence capture (`directus-spike`, `directus-spike-pg`, network). No state remains from the spike.

## Findings

### F1 — DB no-grant blocks data access (proven)

With denied tables in `public` and **no grants** to `directus_editor`:

- `has_table_privilege('public.workspaces','SELECT')` = `f` (as `directus_editor`).
- `SELECT` as `directus_editor` → `permission denied for table workspaces`.
- Directus admin `GET /items/workspaces` and `POST /items/workspaces` → `403 FORBIDDEN` ("no permission to access collection ... or it does not exist").
- `GET /items/site_content` (allowed) → `200 {"data":[]}`; `POST /items/site_content` → success.

**Conclusion:** a dedicated DB role with no privileges on denied tables prevents Directus from reading/writing tenant data. This is the real data-access control.

### F2 — Same-schema no-grant does NOT make tenant tables invisible (critical)

Directus introspects schema via `information_schema` / `pg_catalog` (`@directus/schema` Postgres dialect, `createInspector`; verified at `directus/directus` v11.17.4 `api/src/utils/get-schema.ts` + `packages/schema/src/dialects/postgres.ts`). It filters by configured schemas, not by per-table DML privileges.

Observed with denied tables in the **same** schema Directus inspects (`public`) and no grants:

- `GET /collections` returned **all 13 denied tables** alongside the 6 allowed tables (48 collections total incl. `directus_*`). Denied entries exposed `schema.name`/table metadata (`meta: null`, untracked).
- Directus log: `Could not set primary key "id" for unknown table "<denied>"` during introspection/access — confirming discovery.
- `GET /schema/snapshot` returned `collections: []`, `fields: []` in this run because denied/allowed app tables had no `directus_collections` metadata (untracked). **A snapshot-only gate is insufficient for discovery leakage**; the live `/collections` introspection view is the dangerous surface.

**Conclusion:** D8's stated enforcement "dedicated Postgres role with no privileges on denied tables (the real control)" is **necessary but not sufficient** for "tenant tables must be invisible". Same-schema placement leaks table existence/names/shape to any Directus admin.

### F3 — Schema isolation makes denied tables invisible (proven)

Variant: moved all 13 denied tables to schema `tenant`; `REVOKE ALL ON SCHEMA tenant FROM directus_editor`; `has_schema_privilege('directus_editor','tenant','USAGE')` = `f`; Directus left on its default inspected schema (`public`).

- `GET /collections` → `DENIED_PRESENT []`, all 6 allowed collections present.

**Conclusion:** schema isolation (tenant tables in a schema Directus does not inspect and the DB role cannot `USAGE`) satisfies the "invisible" requirement. This must be the primary boundary, with table-level no-grants as defense in depth.

## Required enforcement stack (recommendation for implementation slices)

1. **Schema isolation (primary, required for "invisible"):** tenant-owned tables live in a dedicated schema (e.g. `tenant`/`app`) that `directus_editor` has **no `USAGE`** on and that is **not** in Directus's inspected schema set. Content collections live in a schema Directus inspects (e.g. `public` or `content`). The Worker/Drizzle connection targets the tenant schema as today; Directus targets only the content schema.
2. **Dedicated DB role, least privilege (real data control):** `directus_editor` gets `CONNECT`, `USAGE`/`CREATE` only where needed for Directus system tables + content schema, and `SELECT,INSERT,UPDATE,DELETE` only on allowlisted content tables. No privileges on tenant schema/tables; no ownership of tenant objects.
3. **`test/content-plane.allowlist.test.ts` (D8 contract, added in this spike):** fails if a denied table appears in a Directus schema snapshot (`collections`/`fields`/`relations`), flags unexpected non-system collections, and fails if any `app/` Worker route imports a Directus client. Pure/fixture-based so it runs without Directus.
4. **No public route / no Directus client in Worker runtime:** Directus behind Cloudflare Access only; Worker reads *published* content through a loader (build-time/webhook cache invalidation), never by importing `directus`/`@directus/sdk`. (The static import guard is in the test; runtime network boundary is an infra checkpoint.)
5. **Snapshot + live audit:** deployment/runbook check compares `GET /collections` (admin, behind Access) against the allowlist and asserts no denied/tenant names appear — catches mis-scoped schema config. Snapshot check alone is not enough (F2).

## Exact resource list — Liam checkpoint (NO resources created)

Create/change **nothing** below without explicit approval. Each item that touches Cloudflare/Neon/auth/third-party resources is a rule-2 checkpoint.

| # | Resource | Kind | Purpose | Notes / risk |
|---|---|---|---|---|
| 1 | **Neon: `tenant`/content schema layout** | Neon schema/role change | Isolate tenant tables from content tables so Directus cannot introspect tenant tables (F3). | Requires a migration plan: move/define tenant tables in `tenant` (or keep current and move content), set `search_path` for app role vs `directus_editor`, verify Drizzle/schema config and `workspace_id` queries unaffected. **Checkpoint: migration design + target Neon branch/project.** |
| 2 | **Neon role `directus_editor`** | Neon role + grants | Least-privilege role Directus connects as. | `CONNECT`; `USAGE` on `directus`-system schema + content schema only; **no `USAGE` on tenant schema**; CRUD only on 6 allowlisted tables; no superuser/owner/bypass RLS. Credentials stored as a secret, never in repo. **Checkpoint.** |
| 3 | **Neon role/grants for Directus system schema** | Neon schema/grant | Directus needs a schema it can own/create system tables in (default `public` or dedicated `directus`). | Avoid mixing Directus system tables with tenant tables; prefer dedicated `directus` schema or keep system+content together and tenant isolated — decide in migration design. **Checkpoint.** |
| 4 | **Directus container host** | Compute (container), not a Worker | Runs `directus/directus:<pinned>` (Node/Koa). D8: separate deploy target. | Candidates: Fly.io, Render, Railway, Cloudflare Containers (if suitable for long-running Node) — **selection is a checkpoint** (cost, region near Neon, secrets, logs). Pin image digest; plan upgrades (spike used 11.17.4; 12.x current). `WEBSOCKETS_ENABLED=false` unless justified. |
| 5 | **Directus env/secrets** | Secret config | `KEY`, `SECRET`, `ADMIN_EMAIL` (valid), `ADMIN_PASSWORD`/bootstrap flow, `DB_*` pointing at Neon via approved driver path, `PUBLIC_URL` (Access hostname), optional `DB_SEARCH_PATH` limited to inspected schemas. | `ADMIN_PASSWORD`/bootstrap: spike showed invalid-email bootstrap fails after migrations; runbook must handle first-admin creation idempotently. Store secrets in host secret manager / approved store, not env files in git. **Checkpoint.** |
| 6 | **Cloudflare Access in front of Directus** | Cloudflare Zero Trust (Access app/policy) | Internal-only editor surface; D8 requires "behind Cloudflare Access, not a Worker, no public route". | Needs Access application, IdP/policy (who can edit content), and a hostname. **Checkpoint (Cloudflare resource + Access policy).** |
| 7 | **Directus subdomain / DNS** | DNS | Stable internal hostname for Access + `PUBLIC_URL`. | **Checkpoint.** |
| 8 | **Object storage for `media_files`** | Storage (if files enabled) | Directus file driver (local disk in container is ephemeral). | S3-compatible/R2/host volume decision; `media_files` table is allowlisted but binary storage backend is separate. **Checkpoint if `media_files` is in scope.** |
| 9 | **Cache invalidation webhook (Directus → Worker)** | HTTP integration + secret | Directus writes; Worker reads published content via build-time loader / signed webhook cache invalidation (D8). | Webhook target must be an authenticated, non-public-mutation-safe endpoint; signing secret. **Checkpoint.** |
| 10 | **PostHog/observability for Directus host** | Optional | Container logs/errors. | Out of scope for this spike; D9 covers product analytics, Workers Observability covers Workers. Directus host observability is a separate decision — `unknown` until chosen. |

## Decisions / unknowns for Liam

- **Directus version:** spike validated 11.17.4 behavior; D8 requires v11.12+. Recommend pinning a specific 11.17.x/12.x digest after licence/feature check. `unknown` which exact pinned version passes Vantage's licence/tier needs until verified.
- **Licence/tier (D8):** Directus BSL; self-hosting/embedding/licensing terms depend on use and version — verify current Directus terms and any paid-tier feature reliance (Flows/SSO limits) before depending on them. `unknown` from this spike.
- **Container host choice:** `unknown` (cost/region/ops tradeoff; Liam checkpoint #4).
- **Schema migration sequencing:** moving tenant tables to a `tenant` schema touches every query path; must be a planned, tested slice with Drizzle/`workspace_id`/RLS-equivalent guards preserved. `unknown` effort until schema inventory is complete.
- **Neon Auth / RLS interaction:** if Neon Auth/RLS policies exist or are planned, schema/role moves must preserve them. `unknown` (not inspected in spike).

## Spike artifacts in repo

- `lib/content-plane/allowlist.ts` — canonical allowlist + snapshot/collection validators (F2/F3 contract encoded).
- `test/content-plane.allowlist.test.ts` — D8 guard: snapshot denied-table detection, unexpected-collection detection, and `app/` Directus-client import scan. Passes locally (`pnpm vitest run test/content-plane.allowlist.test.ts`).

## Shortcut

`shortcut: enforcement proven on local Docker Postgres 16 + Directus 11.17.4 with synthetic tables, not on the real Neon project/schema or behind real Cloudflare Access; schema-migration plan for the live tenant schema is unverified. Upgrade when Liam approves the resource list and the tenant/content schema migration slice is planned against the real Neon branch.`