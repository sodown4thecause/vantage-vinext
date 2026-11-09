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
- Billing, CMS, marketing site. The reference template has these; we take its patterns, not its product.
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
- **Agent plane:** the Worker is the OAuth 2.1 authorization server and resource server. `auth.md` at
  the origin root explains registration; `/.well-known/oauth-protected-resource` (RFC 9728) and
  `/.well-known/api-catalog` (RFC 9727) are served from the edge; PKCE mandatory; dynamic client
  registration for compatibility, client-id-metadata-document preferred for stable integrations;
  tokens audience-bound to one workspace with explicit scopes; consent screen lists the exact scopes;
  refresh-token rotation; revocation from Settings → API & MCP.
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

## What we lift from the reference template

`LubomirGeorgiev/cloudflare-workers-nextjs-saas-template` (vinext + Workers, 1,663 files) already
solves the agent-plane plumbing. We take the design, not the code:

| Their piece | What we take |
|---|---|
| `src/api/operation.ts` | single declaration → OpenAPI + guard + failure responses |
| `src/lib/api/scopes.ts`, `audience.ts` | scope catalog + `account/workspace/any` audience, `x-audience` |
| `src/lib/api/principal.ts` | `Principal` in AsyncLocalStorage, plane-agnostic |
| `src/lib/api/errors.ts`, `field-errors.ts` | RFC 9457 problem+json with stable codes |
| `src/mcp/derive-tools.ts`, `tool-overrides.ts` | MCP tools derived from the document, curated |
| `src/lib/api/api-catalog.ts` | RFC 9727 catalog served before any credential check |
| `src/app/(app)/oauth/authorize/*` | consent screen shape, scope list, `authorize.actions.ts` |
| `src/api/middleware/auth.ts` | bearer + cookie dual auth, per-credential rate limiting |
| route-table audit test | fails a route that declares no scope/audience |
| `docs/api-and-mcp-internals.md` | the reasoning we must not re-litigate |

Rejected from it: Lucia (deprecated as a project), D1 (we are on Postgres), Stripe/CMS (not this
slice), and its hand-rolled crypto choices where Cloudflare's Workers OAuth Provider gives us a
maintained implementation.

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
4. Then resume page porting one route at a time, each with its MCP tool for free.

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
