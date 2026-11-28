> **Archived reference: not an active plan.** See the [current product frame](../../product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

# Data, retrieval and agent-auth design

Status: proposed — awaiting Liam's approval before any resource is created.
Date: 9 Nov 2026. Supersedes the "Slice 3 = Neon + Auth" line in `docs/adr/agentic-workspace.md`
where the two disagree; the ADR's ownership roster and parity rule still stand.

## Intent

One architecture that makes the four tabs work for humans and for agents with no second
implementation: Postgres as the single source of truth, retrieval good enough to cite, and an agent
surface derived from the same route definitions the UI uses. Agent traffic is not an integration
bolted on later; it is the primary consumer, because a person on claude.ai asking "scan X and Reddit
for people complaining about our competitor" and a person clicking the GTM tab must run the same
service functions with the same scopes.

## Non-goals

- App-store listings for ChatGPT, Claude or Grok. MCP + skills + `auth.md` first; listings later.
- Moving off Postgres, or adopting D1/SQLite as the primary store.
- Multi-region active-active, or an availability SLA on free tiers.
- Billing and a marketing site in this phase. When billing is built it uses **Polar** (not Stripe),
  which reinforces rejecting the reference template's Stripe surface. A CMS is in scope only as the
  internal content plane in D8; the blog stays in-repo MDX.
- Vector-store migration. Vectorize stays an escape hatch, not a plan.

## Constraints

- Runs on Workers only: HTTP drivers or Hyperdrive; no raw-TCP database drivers.
- Free tier must be usable in production (low traffic), not a 7-day trial or an inactivity pause.
- Existing Drizzle/Postgres schema and the eight pinned parity routes keep their contracts.
- Every slice ships a check that fails before and passes after; PR closes its issue.
- Cloudflare resource creation, Neon settings and auth-provider changes are a Liam checkpoint.

## Decisions

### D1 — Neon Postgres is the system of record

One database, one schema, `workspace_id` on every tenant-owned row. Vectors (`pgvector`) and lexical
index (`tsvector`) live in the same tables as the evidence they describe, so a citation joins back to
its source row in the same transaction and a deleted workspace takes its vectors with it.

Why not the alternatives: Supabase, Nhost, Appwrite and InsForge pause free projects after a week of
inactivity; Convex and Mongo abandon Drizzle/JSONB/relational citations; Turso and SurrealDB win on
free limits but lose Postgres compatibility, and SurrealDB's free plan is described by its own docs as
for trying it out. A split store (D1 + Vectorize, or Postgres + Qdrant) makes consistency a
distributed-systems problem on day one for a product with no traffic yet.

Ceiling, stated honestly: 1 GB holds roughly 20–25 workspaces at 1,000 documents × 10 chunks ×
768 dims (≈30 MB of vectors per workspace before text and index overhead). At 100 workspaces we need
≈3 GB, which is Neon Launch storage at $0.35/GB-month plus compute — a few dollars, not a migration.

### D2 — Retrieval is hybrid, fused, then reranked

```
query
  ├─ ts_rank (tsvector, workspace-filtered)        top 50
  └─ pgvector HNSW cosine (workspace-filtered)     top 50
        └─ reciprocal rank fusion, k = 60 → dedupe by chunk
              └─ bge-reranker-base on top 20 (Workers AI)
                    └─ 8 passages + citation ids
```

Reranking is a fixed step, not an option: it is the cheapest quality per dollar in the pipeline, and
the agent refuses when the top reranked score is below threshold rather than citing weak evidence.
Every retrieval logs `embedding_model`, `embedding_version`, reranker version, candidate ids and
scores, so a quality regression is attributable to a model change rather than to "search got worse".

Ingestion: Queue consumer → fetch → raw payload to R2 (content-addressed) → heading-aware chunks →
`INSERT` evidence + chunks + usage row in one transaction → batch embeddings → `UPDATE` vectors.
Idempotent on `(workspace_id, source, external_id, content_hash)`.

### D3 — Humans authenticate with WorkOS; agents authenticate with our own OAuth 2.1 server

Two planes, one authorization model:

- **Human plane:** WorkOS AuthKit. Free to 1,000,000 MAU, staging unbilled, and the only vendor with
  published Agent Registration/Agent Auth docs. Our `users`, `workspaces`, `workspace_members` stay in
  Neon keyed by our own UUIDs; `workos_user_id` and `workos_org_id` are columns, never primary keys.
- **Agent plane:** the Worker implements the **WorkOS `auth.md` standard** (borrowed as the protocol,
  not as the authorization server). `auth.md` at the origin root explains registration;
  `/.well-known/oauth-protected-resource` (RFC 9728) and `/.well-known/api-catalog` (RFC 9727) are
  served from the edge; PKCE mandatory; dynamic client registration for compatibility,
  client-id-metadata-document preferred for stable integrations; tokens audience-bound to one
  workspace with explicit scopes; consent screen lists the exact scopes; refresh-token rotation;
  revocation from Settings → API & MCP. The AS/resource state lives in our infrastructure (DO/Neon),
  so WorkOS is never in the token path for agent calls.
- **Never:** an agent holding a human session cookie, or a token that is valid across workspaces.

Why not Neon Auth for the agent plane: no verified protected-resource metadata, dynamic client
registration or `auth.md` support, so it cannot be the authorization server an MCP client discovers.
Why not a single vendor for both: the protocol surface agents need (PRM, DCR, consent, scoped
resource tokens) is not what CIAM vendors optimise for; splitting at the plane boundary and sharing
one `Principal` type keeps route code unaware of which plane issued the credential.

### D4 — One declaration per operation; REST, OpenAPI, docs and MCP tools are all derived

This is the load-bearing decision, and the reference implementation proves it works on vinext:
an endpoint is declared once with its scope, audience and schemas, and the same declaration yields
the route, the OpenAPI 3.1 document, the server-rendered reference page and the MCP tool.

```ts
// src/api/operation.ts — one call, four outputs
apiOperation({
  operationId: "startFirstScan",
  scope: "workspace:scan",
  audience: "workspace",          // "account" | "workspace" | "any" → x-audience
  summary: "Start the first scan for a workspace",
  responses: { 202: jsonResponse({ schema: startScanSchema }) },
})
```

Rules that come with it:

- `scope` is required and typed; `null` must be written deliberately and is allowed for exactly one
  read-only introspection operation (`getCredential`), which tells a refused caller what it holds.
- `audience` narrows a credential: a workspace-scoped key cannot act on another workspace even if a
  route forgets to check. A route that declares no policy fails a route-table audit test, so policy
  is decided, never omitted.
- The guard runs before validation, so a credential that may not call an operation does not learn its
  request schema from a 400.
- MCP tools are derived from the document (`derive-tools.ts`), with `hiddenFromMcp()` and an `x-mcp`
  extension for curation. There is no hand-written tool list, so no route can drift out of parity.
- Errors are RFC 9457 `problem+json`; every failure carries a stable code an agent can branch on.

### D5 — Metering lives in the same transaction as the work

Provider spend (Firecrawl, Scavio, DataForSEO), scan cost and token usage are rows written alongside
the evidence or run they belong to, not a batch job reading logs later. Daily caps and approval
thresholds read those rows, which is what makes `replay: "unsafe"` tools safe to expose to agents.

### D6 — Neon Realtime is deferred to console reactivity, never agent streams

Realtime (live SQL over WebSocket, region-limited, sealed queries) is a good fit for refreshing the
console when evidence lands. It is not a fit for agent token streaming, which stays on Durable Object
`session.watch()`; and any live query must be sealed with the workspace claim so a subscription cannot
cross tenants. Revisit after the first console slice ships.

### D7 — Context.dev is an optional provider behind the ingestion adapter

The Neon Functions `context-dev` template shows brand retrieval from a domain, sourced web answers and
news search — directly useful for "paste your URL and we profile your product". It is a third-party
paid API behind a public function URL that requires its own bearer token, so it enters as one more
adapter behind the existing source policy (Firecrawl primary), never as a deploy surface of ours.
Brand-retrieve is the first thing worth trying there.

### D8 — Directus is the internal content plane, never a tenant data plane

Directus v11.12+ runs on a container host and introspects the Neon database. It is the only component
that writes content collections, and it never serves user traffic.

Why it fits: it adapts to an existing SQL schema instead of generating one, so Neon stays authoritative
(Payload owns and generates its schema, which would mean a second migration chain). Studio, Flows,
files and roles give humans an editor without an admin panel inside the Worker. Native MCP (v11.12+)
plus Agent Skills make that plane agent-reachable for internal editors on day one.

The boundary is an allowlist, enforced three ways:

- **Allowed collections:** `site_content`, `changelog_entries`, `docs_pages`, `email_templates`,
  `artifact_templates`, `media_files`.
- **Denied:** `workspaces`, `workspace_members`, `users`, `evidence`, `chunks`, `artifacts`,
  `citations`, `credentials`, `oauth_clients`, `oauth_grants`, `approvals`, `usage`, `runs`.
- **Enforcement:** a dedicated Postgres role with no privileges on denied tables (the real control);
  `test/content-plane.allowlist.test.ts` failing if a denied table appears in the Directus schema
  snapshot or if a Worker route imports a Directus client; and no public route to the instance.

Runtime and publishing:

- Node/Koa container, separate deploy target, behind Cloudflare Access. Not a Worker, not a public
  agent surface; `SERVE_APP` is internal only.
- Directus writes; the Worker reads *published* content at build time through the same loader shape as
  MDX, with a signed webhook only invalidating cache. Directus downtime therefore cannot 500 a user
  request — the last built content keeps serving.
- Customer agents never touch Directus; they use our `apiOperation` → MCP surface. Directus's own MCP
  is for internal editors.

License: MSCL-1.0-GPL. Free core tier; higher limits and some features need a paid licence or the Open
Innovation Grant, and offering it as a competing hosted service is excluded. Verify tier limits before
relying on Flows or SSO. The blog stays MDX (standing rule); Directus is not the blog.

### D9 — PostHog is the product analytics plane; Workers Observability stays the error plane

PostHog Cloud (US or EU region) is the only product analytics vendor. It is not in the request path.

- **Client:** `posthog-js` in the console, `api_host` pointing at a first-party reverse proxy on our own
  subdomain (Cloudflare Worker, the documented pattern). The subdomain is deliberately not
  `analytics`/`tracking`/`posthog`/`telemetry`; the proxy strips cookies and non-PostHog authorization,
  forwards `CF-Connecting-IP` as `X-Forwarded-For`, and caches `/static/*` and `/array/*`.
- **Server:** capture from the Worker with a plain `fetch` to `/capture/` — no Node SDK — inside
  `ctx.waitUntil`, so a PostHog outage cannot fail or slow a user request.
- **Surface tagging:** every event carries the `operation_id` from `apiOperation` plus
  `surface: web | mcp | agent | cron`. That is how we learn whether agent traffic is actually growing
  without instrumenting a second path.
- **Privacy:** `person_profiles: "identified_only"`, `distinct_id` is our user UUID, no evidence text,
  no email or workspace name in properties, inputs masked, session replay off by default on
  evidence-bearing screens and masked elsewhere. Region chosen once (EU if we need GDPR default).
- **Errors:** Workers Observability remains primary (Sentry is dropped per `AGENTS.md`); PostHog's
  `captureException` is at most a secondary, sampled copy.
- **Flags:** rollout and kill-switches use PostHog feature flags rather than bespoke config rows.
- **Contract:** `test/analytics.events.test.ts` pins event names and required properties, so a rename
  breaks CI instead of silently emptying a dashboard. Same discipline as the parity pins.
- **Ceiling:** free tier is 1M events, 5K recordings, 1M flag requests and 100K exceptions per month,
  **one project**, 1-year retention, and usage stops at the limit instead of billing. Agent traffic is
  high-volume, so per-run aggregates are captured rather than per-tool-call events; the billing limit
  stays at $0 on the free plan.

## Data model (first cut)

```
workspaces(id, name, slug, workos_org_id, plan, created_at)
workspace_members(workspace_id, user_id, role)              -- role ∈ owner|admin|member|viewer
users(id, email, workos_user_id, created_at)
evidence(id, workspace_id, source, external_id, url, title, body, content_hash,
         fetched_at, deleted_at)                            -- immutable
chunks(id, workspace_id, evidence_id, text, heading_path, tsv tsvector,
       embedding vector(768), embedding_model, embedding_version, deleted_at)
artifacts(id, workspace_id, lane, title, blocks jsonb, created_by, created_at)
citations(artifact_id | message_id, chunk_id, span_start, span_end, score)
credentials(id, workspace_id | user_id, kind, scopes text[], expires_at, revoked_at)
oauth_clients(client_id, metadata jsonb, registration_source, created_at)
oauth_grants(client_id, workspace_id, scopes text[], created_at, revoked_at)
approvals(id, run_id, actor, tool, args jsonb, estimate, decided_at, idempotency_key)
usage(id, workspace_id, kind, quantity, unit_cost, provider, occurred_at)
runs(id, workspace_id, operation_id, status, milestones jsonb, spend, started_at, finished_at)
```

Indexes: HNSW on `chunks.embedding` (cosine), GIN on `chunks.tsv`, composite
`(workspace_id, deleted_at)` on every tenant table. Row-level security is defence in depth; every
query still carries `workspace_id` from the resolved `Principal`.

## Agent surface

| Path | Purpose |
|---|---|
| `/auth.md` | How an agent registers, what it can ask for, how to get a token |
| `/.well-known/oauth-protected-resource` | RFC 9728 metadata for the MCP resource |
| `/.well-known/api-catalog` | RFC 9727 linkset: OpenAPI doc, human docs, PRM per API |
| `/api/v1/openapi.json` | Generated document, one source for docs and tools |
| `/api/v1/*` | Versioned REST, Hono, same service layer as server actions |
| `/mcp` | Remote MCP server, tools derived from the document |
| `/skills/*.md` | Installable skill packs for agents that cannot use MCP yet |
| `GET /api/v1/credential` | Unscoped introspection: kind, workspace, scopes in force |

Connect guides (Claude Code, claude.ai, ChatGPT, Cursor, VS Code, Codex, Grok CLI) are generated from
one constant, not written per client.

## What we lift from the reference template (north-star, not a fork base)

`LubomirGeorgiev/cloudflare-workers-nextjs-saas-template` (vinext + Workers, 1,663 files) solves the
agent-plane plumbing on the same vinext generation as us. It is the **north star for the agent plane
and the e2e test discipline**; it is not a fork base because its foundations are D1/SQLite
(946-line schema, 20+ migrations, 6 files on `sqlite-core`), stale/absent Lucia auth, `[locale]`
routing that would fork every pinned parity URL, and product surface we do not ship (Stripe, CMS,
i18n, admin billing). Forking it means rewriting its schema to pg-core and replacing its auth plane,
which is most of the work with all of the merge risk.

**Strategy (approved): reference fork.** Vendor the agent-plane modules, adapted to Postgres and
workspace tenancy. Pin the source commit in the vendor file header and diff upstream deliberately;
do not subtree-merge the repo.

Reference pin: `LubomirGeorgiev/cloudflare-workers-nextjs-saas-template@41b95c24e451` (2026-11-08).

| Module to vendor | Adaptation |
|---|---|
| `src/api/operation.ts`, `openapi-document.ts`, `openapi-walk.ts` | keep; wire to our router |
| `src/lib/api/scopes.ts`, `audience.ts`, `openapi-extensions.ts` | rename `team` audience → `workspace`; scopes are our catalog |
| `src/lib/api/principal.ts` | keep shape; resolve from WorkOS session or OAuth token, not Lucia/KV |
| `src/lib/api/errors.ts`, `field-errors.ts`, `error-details.ts` | keep as-is (RFC 9457) |
| `src/mcp/derive-tools.ts`, `tool-overrides.ts` | keep; tools come from our document |
| `src/lib/api/api-catalog.ts` | keep; RFC 9727 |
| `src/app/.../oauth/authorize/*` (consent screen) | keep shape; back with our OAuth AS (AS state in DO or Neon), not template provider |
| `src/api/middleware/auth.ts`, `rate-limit-headers.ts` | keep dual-auth shape; credential reads move to Neon (pg-core), not D1 |
| route-table audit test | keep; it is the guard that stops parity rotting |
| `docs/api-and-mcp-internals.md` | read as the reasoning we must not re-litigate |
| e2e harness (`test:e2e`, `check:vinext`, `check:startup`) | adopt the split and boot-the-worker e2e (closes #30) |

**Rejected outright:** Lucia/KV sessions (replaced by WorkOS + our OAuth 2.1 AS, D3), D1/SQLite
dialect and all 20 migrations (Neon pg-core, fresh chain), `[locale]` routing, Stripe (billing will
use Polar when the time comes), CMS, i18n, admin billing, and any crypto where Workers OAuth Provider
is the maintained implementation.

## Testing

Four layers, each catching what the one below cannot:

1. **Unit** — pure functions (`buildFirstScanStatus`, RRF fusion, chunking, scope narrowing).
2. **Contract** — per pinned route: status, content-type, body shape against a fixture. Already live
   for 8 pins; extends to every derived operation.
3. **Route-table audit** — enumerate the router; fail if any operation lacks scope/audience or if the
   scope catalog and the consent screen disagree. This is the test that stops parity rotting.
4. **End-to-end** — boot the built Worker (`vinext dev` / `wrangler dev`) and hit real HTTP: OAuth
   discovery → DCR → authorize → token → `/mcp` tools/list → one tool call → 200 with the documented
   shape, plus a workspace-B token refused on workspace-A (403, problem+json). This is issue #30 and
   the only layer that catches a handler which passes unit tests and still 500s in the runtime.

RAG quality is a separate gate: 40 golden questions per workspace archetype, scored on recall@10,
citation precision and correct refusal, run on a fixture corpus in CI. A model or chunker change must
move those numbers or explain why not.

## Cost model

| Workspaces | Storage | Monthly floor |
|---|---|---|
| 10 | ~0.3 GB vectors + text | $5 Workers + $0 Neon + $0 WorkOS |
| 100 | ~3 GB | $5 + ~$1–3 Neon storage/compute |
| 1,000 | ~30 GB | $5 + Neon Launch storage/compute; Vectorize optional |

Workers Paid absorbs Queues, R2, Workers AI (embed + rerank), D1-if-ever, Vectorize-if-ever, and DO.
AI Search ($0.75/1k semantic queries after 1k) is only for the public docs corpus if we adopt it.

## Sequencing

1. **Slice 3a (vertical):** schema migration + `Principal` + WorkOS session + `GET /api/v1/credential`
   + `/auth.md` + PRM + one route that asks the knowledge base and returns cited passages, page
   section, contract test, route-table audit, memory fixture adapter for CI.
2. **Slice 3b:** OAuth 2.1 authorize/token/consent + `/mcp` derived tools + connect guides; the parity
   pins for `/api/auth/[...path]` and `/api/mcp` go green.
3. **Slice 3c:** ingestion Queue + R2 + embeddings; `DELETE /api/workspace/artifacts/[id]` alongside.
4. **Content plane (parallel, gated on the resource checkpoint):** Directus spike per D8 — allowlist
   test first, then Studio, then the build-time publish path.
5. **Analytics:** PostHog proxy Worker and the event-schema test land with 3a/3b, tagged by surface.
6. Then resume page porting one route at a time, each with its MCP tool for free.

## Risks

- **Tenant isolation** is the one that ends the company: test cross-workspace reads, vectors, MCP
  tools, live queries and citation joins adversarially before any real data lands.
- **Protocol drift**: clients differ on DCR vs CIMD, PKCE and resource indicators. Test with the real
  clients (Claude, ChatGPT, Cursor, VS Code) at 3b, not with a mock.
- **Quota cliffs**: Neon scale-to-zero wake latency on first request, 1 GB ceiling, WorkOS MAU.
- **Free-tier credibility**: WorkOS's 1M MAU is generous but is a vendor in the sign-in path; keep
  Better Auth (self-hosted, same Postgres) as the documented fallback.
- **Retrieval quality on dev identifiers**: `kubectl`, `CVE-2024-1234`, `@scope/pkg` need lexical
  matching; hybrid is required, dense-only will fail the golden set.
- **Content-plane bypass**: Directus writes to the same database we meter and gate, and its roles
  cannot express `workspace_id`. The DB-role privilege boundary and the allowlist test are the
  control; without both, a content tool becomes an unmetered, ungated write path into tenant data.

## Open questions for Liam

1. WorkOS account creation and org/project setup — checkpoint per the ADR.
2. Neon project region (Realtime support is region-limited; pick a supported region now to avoid a
   later move).
3. Whether ingestion runs on Queues (preferred) or DO alarms for the first cut.

## Sources

- Neon plans and extensions — https://neon.com/docs/introduction/plans, https://neon.com/docs/extensions/pgvector
- Neon Realtime — https://neon.com/docs/realtime/quickstart
- Cloudflare Workers/D1/Vectorize pricing — https://developers.cloudflare.com/workers/platform/pricing/,
  https://developers.cloudflare.com/d1/platform/pricing/, https://developers.cloudflare.com/vectorize/platform/pricing/
- Cloudflare AI Search limits — https://developers.cloudflare.com/ai-search/platform/limits-pricing/
- Workers AI reranker — https://developers.cloudflare.com/workers-ai/models/ (bge-reranker-base)
- WorkOS pricing — https://workos.com/pricing; auth.md — https://github.com/workos/auth.md
- RFC 9728 / RFC 9727 — protected resource metadata and API catalog
- Reference implementation — https://github.com/LubomirGeorgiev/cloudflare-workers-nextjs-saas-template
  (`docs/api-and-mcp-internals.md`, `docs/extending-api-and-mcp.md`)
- Context.dev template — https://neon.com/functions/templates/context-dev
- Directus architecture — https://directus.io/docs/getting-started/architecture
- Directus licensing (MSCL) — https://directus.io/docs/licensing/overview, https://github.com/directus/directus/blob/main/license
- Directus MCP — https://directus.io/docs/guides/ai/mcp
