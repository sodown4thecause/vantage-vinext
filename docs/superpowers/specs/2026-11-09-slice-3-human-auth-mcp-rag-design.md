> **Archived reference: not an active plan.** See the [current product frame](../../product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

# Slice 3 — Human sign-up, agent OAuth, and the retrieval vertical

Status: proposed — needs Liam's approval before any code.
Date: 2026-11-09
Parent spec: `docs/superpowers/specs/2026-11-09-data-rag-auth-design.md` (D1–D9).

## Intent

A person using Claude Code adds Vantage as a remote MCP server. Claude Code opens
their browser once, they sign in with an email code — no password, no account
form, no vendor dashboard — and from then on their agent can read their workspace
and search its evidence with citations.

One human, one workspace, one token per connection. The agent never holds the
human's session and never sees another workspace.

## Why now

The discovery half is already live (`/auth.md`, `/.well-known/oauth-protected-resource`,
`/.well-known/oauth-authorization-server`) but every endpoint it advertises
(`/oauth/register`, `/oauth/token`, `/oauth/revoke`, `/auth-agents`,
`/api/mcp`) is a 404, and `/auth.md` currently promises an anonymous trial we are
dropping.

Nothing in the repo talks to Neon yet: `lib/workspace/index.ts` refuses because
`ArtifactsService` has no real backend, and `lib/workspace/access.ts` returns 401
because there is no session to verify. The database is provisioned and unused.

This slice makes the promise true and turns the database on.

## Base: this is mostly a port, not a greenfield build

`sodown4thecause/vantage@71c667a` is checked out at
`/home/exedev/work/repos/vantage-opennext`. It already implements the agent half
of this slice, with tests:

| Port as-is (adapting imports) | Path in the reference |
| --- | --- |
| OAuth flow, PKCE, redirect validation, token store | `lib/agent/oauth/{flow,pkce,redirect,store}.ts` |
| Token/code hashing, assertion signing | `lib/agent/{crypto,assertion}.ts` |
| DCR | `lib/agent/registration.ts` |
| MCP bearer verification + 401 challenge | `lib/agent/mcp/auth.ts` |
| MCP protocol (initialize, tools/list, tools/call) | `lib/agent/mcp/protocol.ts` |
| Hand-written tool registry | `lib/agent/mcp/tools.ts` |
| Drizzle client + schema patterns | `lib/db/{client,schema,rows}.ts` |
| Tests | `test/{agent-oauth,auth-session,workspace-authorization}.test.ts` |

Two things in the reference do **not** carry over and are new work here:

- **Identity.** The reference uses Neon Auth (`createNeonAuth`,
  `@neondatabase/auth/next/server`, `@neondatabase/auth-ui`) — hosted Better Auth,
  a vendor in the sign-in path. This slice replaces it with self-hosted Better
  Auth behind the same `/api/auth/[...all]` route surface. That module and the
  sign-in page are the only identity code we write.
- **Retrieval.** The reference stores vectors in Cloudflare Vectorize
  (`lib/embeddings/store.ts`, `@cf/qwen/qwen3-embedding-0.6b`) and has no
  `pgvector`, `tsvector`, RRF or reranker. The hybrid pipeline (D2 of the parent
  spec) is written here from scratch, plus chunking and the migration chain.

Nothing in `vantage-vinext` touches Neon yet, so the schema, `drizzle.config.ts`
and migration `0001` are new.

## Goals

1. **Human identity, self-hosted.** Email one-time code → session cookie. First
   successful sign-in creates the user and their workspace. No WorkOS, no
   third-party identity provider, no passwords.
2. **Agent OAuth 2.1 authorization server.** Dynamic client registration, PKCE
   (S256 only), authorize + consent, code exchange, refresh rotation, revocation.
   Every token is bound to `(user, workspace, scopes)`.
3. **`/api/mcp`.** Streamable HTTP, bearer only, four tools:
   `get_workspace_context`, `search_evidence`, `draft_reply`, `list_saved_artifacts`.
4. **Hybrid retrieval.** pgvector HNSW + `tsvector` GIN, fused with RRF (k = 60),
   reranked with `@cf/baai/bge-reranker-base`, returned with citation ids, and
   refused when the reranked top score is below threshold. Every retrieval logged.
5. **Neon is the system of record.** Drizzle schema + migration chain, and
   `ArtifactsService` / `authorizeWorkspace` implemented over it.
6. **Isolation and auth tests** that would fail if the tenant boundary broke.

## Non-goals

- Ingestion (Queue → R2 → embeddings). Evidence is seeded by `pnpm seed:evidence`
  from the reference fixtures (`test/fixtures/{reddit,producthunt,x,youtube}.json`
  at 71c667a) plus a dozen authored documents about a fictional product; spec 3c
  owns the real pipeline. **Seed scope (resolved):** the script accepts an
  optional `--workspace-id` (UUID) and seeds fixtures into that workspace. If
  omitted in dev, it seeds into every existing workspace; in tests it must target
  the test workspace explicitly. A fresh workspace therefore returns
  `{ refused: true, reason: "no_evidence" }` until seeded — correct behaviour, not
  a bug, and the seed script is how the demo flow shows citations.
- Passkeys, GitHub/Google sign-in, any hosted IdP. Better Auth owns the session
  mechanics; the email code is the only factor.
- Anonymous trial and claim flow (dropped: human-first).
- Directus, PostHog, Neon Realtime, billing.
- Claude Code skill/plugin packaging. The MCP tool descriptions are the skill
  surface for now; a `skills/vantage/` package comes after the tools are stable.
- Production deploy configuration. Dev origin is `http://localhost:3000`.

## Anti-goals

- A token valid in more than one workspace.
- An agent holding a human session cookie.
- Dense-only retrieval.
- Plaintext tokens, codes, or session values at rest.
- A route that trusts a `workspaceId` from the request body without checking
  membership.

## Constraints

- vinext 1.4.4 on Workers; route handlers are Fetch API only.
- **Neon HTTP driver has no interactive transactions.** Drizzle's
  `db.transaction(async (tx) => …)` does not work over `neon-http`. Multi-row
  atomicity uses `sql.transaction([...])` batched statements or one CTE. The
  metering-in-the-same-transaction rule (D5) is implemented with a CTE or a
  batched `sql.transaction`, not with an interactive transaction.
- `cloudflare.config.ts` currently declares only `ASSETS`. This slice adds
  `AI: bindings.ai()` and `HYPERDRIVE`-free direct `DATABASE_URL` access via
  `@neondatabase/serverless`.
- Workers AI models: embeddings `@cf/baai/bge-base-en-v1.5` (768 dims),
  reranker `@cf/baai/bge-reranker-base`. The parent spec's 768 dimensions are
  kept on purpose — the D1 capacity math depends on them — even though the
  reference embeds with `@cf/qwen/qwen3-embedding-0.6b` into Vectorize. Model
  name and dimension live in one config module so a switch is one edit and one
  re-embed run.
- Free tier: one workspace per user, 5 conversations/day, 1 scan/day, paid
  provider calls off by default.

## Approaches considered

| Option | Trade-off | Verdict |
| --- | --- | --- |
| **A. WorkOS AuthKit for humans** | Hosted sign-in page for free; needs a WorkOS project, a vendor in the sign-in path, and the Liam checkpoint. | Rejected by Liam ("no workos"). |
| **B. Better Auth + Drizzle on Neon, email code** | No vendor dashboard; we own the page, session, and OTP; roughly a day more work. | **Chosen.** |
| C. Hand-rolled sessions + OTP | ~300 lines of security-sensitive code we would own and audit. | Rejected: no reason to out-write a library here. |
| D. Anonymous trial, claim later | What the current `auth.md` describes; adds a second identity plane and a claim flow. | Dropped: a human drives the agent. |

The agent plane (DCR, PKCE, authorize, token, rotation, revocation, workspace
binding) is identical under every option. Only "who verifies the human" changes,
and every route sees only a `Principal`, so the identity provider can be swapped
without touching tool code.

## Decisions

### D3.1 — Identity: Better Auth, not hand-rolled

Better Auth with the Drizzle adapter over `neon-http`, the `emailOTP` plugin, and
httpOnly sessions, mounted at `/api/auth/[...all]`. Better Auth owns code
generation/expiry/attempts, session tokens, CSRF, and cookie flags.

Risk: Better Auth has not been run against `drizzle-orm/neon-http` in this repo.
A timeboxed spike runs before the plan is finalized; if it does not work, the
fallback is a three-table session store (`auth_codes`, `auth_sessions`,
`auth_attempts`) behind the same `/api/auth/*` route surface. The rest of the
design is unaffected.

### D3.2 — Email delivery is an interface with two implementations

`lib/auth/email.ts` exports `sendSignInCode(to, code)`. Dev selects a console
sink that logs the code to the server output; production selects Resend when
`RESEND_API_KEY` is set and fails closed (no code issued) when it is not. No
secret is ever logged. Production sender address is an open question.

### D3.3 — Sign-up is sign-in

There is no separate registration route. A verified email with no user row
creates one; a user with no workspace gets one created in the same request
(name from the email local part, random slug). On workspace creation, a row is
also inserted into `workspace_context` with empty/default values (`product`,
`audience`, `topics` null/empty) so `get_workspace_context` returns a valid
object. The session is issued only after the workspace exists, so a session
always has a workspace.

### D3.4 — OAuth state lives in Neon, hashed

Tables `oauth_clients`, `oauth_authorization_codes`, `oauth_tokens`. Codes and
tokens are stored as HMAC-SHA-256 with `AGENT_TOKEN_PEPPER`; lookup is by hash.
Code TTL 10 min, access token 1 h, refresh 30 d with rotation on every use
(the old refresh is revoked in the same batched write). Revocation is
idempotent.

### D3.5 — Authorize requires a session; consent is explicit

`GET /auth-agents` validates the client, redirect URI (exact match), PKCE
challenge, and requested scopes, then requires a session. Without one it
redirects to `/sign-in?next=/auth-agents?…`. With one it renders a consent page
listing the client name and the exact scopes. `POST` creates the code and
redirects with `code` and `state`. Unknown or unrequested scopes are dropped,
never granted by default.

### D3.6 — Dynamic client registration is public-client only

`POST /oauth/register` accepts `token_endpoint_auth_method: "none"` only, up to
5 redirect URIs, each `https:` or `http://localhost` / `http://127.0.0.1`.
`client_id` is a random UUID; no secret is issued. Registration is rate-limited
per IP. This is what Claude Code uses; a client-id-metadata-document path is
not implemented yet.

### D3.7 — Tokens are opaque and bound to one workspace

Access and refresh tokens are opaque 32-byte random strings. The row is the
claim set — `sub` (user), `workspace_id`, `scopes`, `client_id`, `audience`,
`expires_at` — so verification is one indexed lookup plus expiry and revocation
checks, and revocation takes effect on the next request rather than at token
expiry. **Format (resolved):** opaque tokens stored as HMAC-SHA-256 hashes
(no JWTs). This enables immediate family-wide revocation on refresh reuse
and avoids signing key distribution/rotation complexity. `/api/mcp` rejects a
token whose workspace does not match the resource it is acting on, and every
tool re-checks membership in the same query that reads data. There is no
"switch workspace" endpoint.

The reference implementation already works this way (`findToken(hashSecret(…))`
in `lib/agent/mcp/auth.ts`), so the port keeps it.

### D3.8 — Retrieval pipeline

```
query
  ├─ ts_rank over tsvector (workspace-filtered)   top 50
  └─ pgvector HNSW cosine (workspace-filtered)    top 50
        └─ RRF, k = 60, dedupe by chunk id
              └─ bge-reranker-base on top 20
                    └─ 8 passages + citation ids
```

- Chunks are heading-aware, 300–500 tokens, 15% overlap, stored with the
  heading path so a citation reads "H1 › H2".
- `evidence_chunks.embedding vector(768)`, HNSW `m=16, ef_construction=64`,
  `vector_cosine_ops`.
- `evidence.search_vector tsvector` is a generated column with a GIN index.
- Refusal: if the top rerank score `< 0.25` (initial value, calibrated against
  the golden set), return `{ passages: [], refused: true, reason }`. A refusal
  is a success, not an error.
- Degradation: if the reranker call fails, return the fused top 8 with
  `rerank: "skipped"` and log it; if the embedding call fails, run lexical only
  with `dense: "skipped"`.
- `retrieval_logs` records query hash (not raw query text), workspace, models
  and versions, candidate ids, scores, top score, refused flag, latency.

### D3.9 — MCP tool set for this slice

| Tool | Scope | Reads |
| --- | --- | --- |
| `get_workspace_context` | `vantage.read` | workspace name, product/audience/topics |
| `search_evidence` | `vantage.read` | hybrid retrieval, citations |
| `draft_reply` | `vantage.draft` | retrieval + one Workers AI generation; returns text only |
| `list_saved_artifacts` | `vantage.read` | saved artifacts, newest first |

`draft_reply` never writes, never posts, and is rate-limited per workspace.
Tools return MCP `content` blocks (text) plus `structuredContent` for tests.

**Tool derivation (resolved, D4):** following `AGENTS.md` D4, operations are
declared once via `apiOperation()` (scope, audience, schemas, errors). The
same declarations yield routes, OpenAPI 3.1, and MCP tools via
`derive-tools.ts` with `hiddenFromMcp()`/`x-mcp` curation. Slice 3 implements
the minimal declaration surface for these four tools (and reuses the
reference's patterns where they align), with no hand-written ad-hoc tool
list. The registry/declaration is the source of truth.

`draft_reply` generation uses `DRAFT_MODEL` (default
`@cf/meta/llama-3.1-8b-instruct`), configurable via env var, through the AI
Gateway `vantage` when the binding is present and directly otherwise — the
same shape as the reference's `lib/embeddings/embed.ts`. The model choice is
recorded in `retrieval_logs`/generation metadata where applicable.

### D3.10 — `auth.md` and metadata are rewritten to match

The anonymous-registration and claim sections are removed. The document becomes:
connect from Claude Code, sign in with an email code, what the scopes allow, the
four tools, the free tier, and the rules. `agent_auth` is removed from the AS
metadata; `identity_endpoint`/`claim_endpoint` do not exist.

`agentRegistrationEnabled()` is currently inert in production by design. This
slice keeps the env gate for staging safety but allows `VANTAGE_DEPLOY_ENV`
other than production, and production requires `AGENT_REGISTRATION_ENABLED=true`
plus `AGENT_TOKEN_PEPPER` — a missing pepper fails closed at boot, not mid-flow.

### D3.11 — Workspace seam replaced, not duplicated

`authorizeWorkspace` resolves the session cookie → user → membership and returns
the same `WorkspaceAuthorization` shape, so existing workspace routes stop
returning 401. `ArtifactsService` gets a Neon implementation selected when
`DATABASE_URL` is present; the memory backend stays for `VANTAGE_BACKEND=memory`
and tests.

## Data model (first cut)

Better Auth tables keep their default names: `user`, `session`, `account`,
`verification`. App tables:

```
workspaces(id uuid pk, name text, slug text unique, created_at, plan text default 'free')
workspace_members(workspace_id fk, user_id fk, role text, created_at, pk(workspace_id,user_id))
saved_artifacts(id uuid pk, workspace_id fk, lane text, title text, blocks jsonb, created_at)
evidence(id uuid pk, workspace_id fk, source text, external_id text, url text,
         author text, title text, body text, published_at timestamptz,
         content_hash text, embedding_model text, embedding_version text,
         search_vector tsvector generated, created_at,
         unique(workspace_id, source, external_id, content_hash))
evidence_chunks(id uuid pk, workspace_id fk, evidence_id fk, ordinal int,
                heading_path text, text text, tokens int,
                embedding vector(768), unique(evidence_id, ordinal))
retrieval_logs(id uuid pk, workspace_id fk, query_hash text, candidates jsonb,
               scores jsonb, top_score real, refused bool, latency_ms int, created_at)
oauth_clients(client_id text pk, client_name text, redirect_uris text[],
              created_at, last_used_at)
oauth_authorization_codes(code_hash text pk, client_id fk, user_id fk,
                          workspace_id fk, scopes text[], code_challenge text,
                          redirect_uri text, expires_at, consumed_at)
oauth_tokens(token_hash text pk, kind text, client_id fk, user_id fk,
             workspace_id fk, scopes text[], audience text, expires_at,
             revoked_at, rotated_from text, created_at)
workspace_context(workspace_id pk fk, product text, audience text, competitors text[],
                  topics text[], updated_at)
usage_events(id uuid pk, workspace_id fk, kind text, meta jsonb, created_at)
```

Every tenant table carries `workspace_id` and every query filters it. No
row-level security this slice: the pool connection is shared, so RLS would need
a per-request `SET LOCAL` that `neon-http` cannot keep across statements.
Isolation is enforced in the query layer and proven adversarially.

## Flows

### Connect from Claude Code

```
$ claude mcp add --transport http vantage http://localhost:3000/api/mcp
$ claude   # then /mcp → vantage → authenticate
```

1. Claude Code `POST /api/mcp` without a token → `401` +
   `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource"`.
2. It reads PRM and AS metadata, then `POST /oauth/register` → `client_id`.
3. It opens `/auth-agents?response_type=code&client_id=…&redirect_uri=…&code_challenge=…&scope=vantage.read vantage.draft&state=…`.
4. No session → `/sign-in?next=…`; the human enters their email, receives a
   code, enters it. First time: user + workspace created.
5. Consent page lists the client and scopes → approve → redirect to the
   client's loopback with `code`.
6. `POST /oauth/token` with `code_verifier` → access + refresh.
7. `POST /api/mcp` with the bearer → `initialize`, `tools/list`, `tools/call`.

### Retrieval

`search_evidence` → embed query → two ranked lists (50 + 50) → RRF → rerank top
20 → 8 passages → log → return text blocks with `[evidence:<id>#<ordinal>]`
citations.

## Failure modes

| Failure | Behaviour |
| --- | --- |
| Email sender not configured (prod) | No code issued, 503, no email logged |
| Code wrong 5× | Code revoked, 429 with `Retry-After` |
| Redirect URI mismatch | 400 `invalid_request`, nothing issued |
| Expired/consumed code | 400 `invalid_grant` |
| Refresh reuse after rotation | Whole token family revoked, 400 |
| Cross-workspace token | 403, no data read |
| Reranker down | Fused results, `rerank: "skipped"` |
| Embeddings down | Lexical only, `dense: "skipped"` |
| Empty corpus | `refused: true`, reason `no_evidence` |
| Workers AI timeout | 504 from `/api/mcp` with a retryable `isError` result |

## Testing

- **Unit (no DB).** RRF ordering and dedupe; PKCE S256 verification; scope
  parsing; redirect-URI validation; HMAC hashing; chunker headings and overlap;
  refusal threshold; `auth.md` contains no anonymous section.
- **Integration (Neon test branch, `TEST_DATABASE_URL`).** Migrations apply from
  empty; cross-workspace `SELECT`s return zero rows; a token for workspace A
  cannot read B through any tool; code is single-use; refresh reuse revokes the
  family; consent requires a session; DCR rejects a `javascript:` redirect.
  Tests skip with a loud reason when the branch URL is absent, and the PR says
  plainly whether they ran. They are not "done" by skipping.
- **Contract.** A recorded `initialize → tools/list → tools/call` exchange
  replayed against `/api/mcp`, asserting tool names, schemas, and the 401
  challenge header.
- **Golden set.** The parent spec's numbers win: 40 queries with expected chunk
  ids, recall@10 ≥ 0.8 and citation precision ≥ 0.8, plus the lexical-only case
  (`CVE-2024-1234`, `@scope/pkg`) where dense-only must fail and hybrid must not.
  The fixture corpus is the seeded one, committed under `test/fixtures/rag/`.
  The refusal threshold is calibrated once against it and committed as a
  constant; the calibration run is recorded in the PR. **Execution (resolved):**
  golden-set and integration tests run locally and in CI where provisioned
  against a Neon test branch via `TEST_DATABASE_URL`. When the URL is absent,
  tests skip with a loud reason (not silently); a PR that ships Slice 3 must
  state whether they ran.
- **Gate.** `pnpm typecheck && pnpm test && pnpm build` before the PR.

## Plan outline (2–5 minute tasks in the plan)

1. Spike Better Auth + `drizzle-orm/neon-http` on vinext; record the verdict.
2. Drizzle config, schema, migration `0001`, migration test on a throwaway branch.
3. Email sink + `sendSignInCode` + `/api/auth/[...all]` + `/sign-in` page.
4. Workspace creation on first sign-in; session → `Principal` helper.
5. `authorizeWorkspace` over sessions; `ArtifactsService` over Neon; route tests.
6. `/oauth/register` + tests.
7. `/auth-agents` authorize + consent + tests.
8. `/oauth/token` + `/oauth/revoke` + rotation tests.
9. `/api/mcp` transport, bearer verification, `tools/list` + contract test.
10. Four tools; `draft_reply` behind `vantage.draft`.
11. Embedding + chunking + seed script.
12. Hybrid query, RRF, rerank, refusal, retrieval log + golden set.
13. Rewrite `auth.md`, AS metadata, config gates; delete anonymous constants.
14. Docs + `pnpm typecheck && pnpm test && pnpm build`; PR.

## Cost

- Seed corpus ≈ 300 chunks × 768 dims ≈ 1 MB of vectors; embeddings are a few
  Workers AI invocations, cents.
- Rerank: top 20 per query, one call.
- Neon free tier covers this; no paid add-ons.

## Open questions for Liam

1. **Neon `test` branch (resolved).** The isolation and rotation tests require a
   real Postgres. Create/use a `test` branch on the Neon project
   (`sparkling-frog-53378836`) as needed; set `TEST_DATABASE_URL` in
   `.env.test.local`. When `TEST_DATABASE_URL` is absent, integration/safety
   tests skip with a loud reason (not silently), and the PR must state whether
   they ran. A slice whose isolation tests did not run is not mergeable if they
   were expected to run.
2. Production origin and email sender are deferred with the production deploy
   (non-goal this slice). Dev stays `http://localhost:3000` with the console email
   sink; both are one config value when we ship.
