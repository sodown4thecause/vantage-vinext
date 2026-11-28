> **Archived reference: not an active plan.** See the [current product frame](../../product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

# Slice 3 — Human auth, agent OAuth, and hybrid retrieval Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A human signs in with an email code (self-hosted Better Auth), gets a
workspace, and connects Claude Code to `/api/mcp` through OAuth 2.1 (DCR, PKCE,
consent, opaque tokens). Four MCP tools are backed by hybrid retrieval on Neon.

**Architecture:** Port the agent/OAuth/MCP plumbing from
`sodown4thecause/vantage@71c667a` (checked out at
`/home/exedev/work/repos/vantage-opennext`). Replace hosted Neon Auth with
self-hosted Better Auth (Drizzle adapter, emailOTP) over
`@neondatabase/serverless`. Write the pgvector + tsvector pipeline here. Every
tenant row is filtered by `workspace_id`.

**Tech Stack:** vinext 1.4.4 on Workers, Drizzle ORM + drizzle-kit,
`@neondatabase/serverless` (HTTP), Better Auth, Zod, Workers AI
(`@cf/baai/bge-base-en-v1.5`, `@cf/baai/bge-reranker-base`,
`@cf/meta/llama-3.1-8b-instruct`), pgvector, tsvector, vitest.

**Spec:** `docs/superpowers/specs/2026-11-09-slice-3-human-auth-mcp-rag-design.md`

## Global Constraints

- Neon HTTP driver has **no interactive transactions**. Never call
  `db.transaction(async (tx) => …)`. Use one statement, a CTE, or
  `sql.transaction([...])` for batched writes.
- Embeddings are 768 dims, `vector_cosine_ops`, HNSW `m=16, ef_construction=64`.
- Tokens are opaque 32-byte random strings, stored as HMAC-SHA-256 with
  `AGENT_TOKEN_PEPPER`; never plaintext, never JWTs.
- Every tenant query filters `workspace_id`; no route trusts a body `workspaceId`.
- No WorkOS. Production requires `AGENT_REGISTRATION_ENABLED=true` and a
  non-empty `AGENT_TOKEN_PEPPER`; missing pepper fails closed.
- `cloudflare.config.ts` gains `AI: bindings.ai()`.
- Model names live in `lib/rag/models.ts` only.
- Gate: `pnpm typecheck && pnpm test && pnpm build`.

## Review Focus

1. **401 challenge on `/api/mcp`.** A request with no bearer must return `401`
   with `WWW-Authenticate: Bearer resource_metadata="…"`. Without it Claude Code
   never discovers where to authenticate. Pinned in Task 8.
2. **Redirect-URI validation.** `javascript:`, `data:`, a fragment, a different
   host, or a path prefix must all be rejected; only exact `https:` or
   `http://localhost`/`127.0.0.1` matches pass. Pinned in Task 5.
3. **Cross-workspace reads.** A token minted for workspace A must return zero
   rows and never another workspace's evidence, artifacts or context. Pinned in
   Tasks 4, 9 and 11.
4. **Refresh rotation and reuse.** Reusing a rotated refresh token must revoke
   the whole family, not just reject one call. Pinned in Task 7.
5. **Refusal, not empty success.** An unseeded workspace or a low rerank score
   returns `{ refused: true, reason }`; a query with no hits must not look like a
   successful empty answer. Pinned in Task 11.

---

## File structure

```
lib/db/client.ts            Neon http drizzle client (lazy)
lib/db/schema.ts            all tables, one file
drizzle.config.ts           drizzle-kit config
drizzle/0001_*.sql          extension + tables + indexes
lib/auth/server.ts          betterAuth() singleton (lazy Proxy)
lib/auth/email.ts           sendSignInCode interface, console + Resend
lib/auth/workspace.ts       ensureWorkspaceForUser()
lib/auth/session.ts         getSessionUser(req) -> SessionUser | null
lib/agent/crypto.ts         ported (hashSecret, randomToken, …)
lib/agent/oauth/pkce.ts     ported
lib/agent/oauth/redirect.ts ported
lib/agent/oauth/store.ts    ported, registration/claim removed
lib/agent/oauth/flow.ts     ported, registration/claim removed
lib/agent/mcp/protocol.ts   ported, tool registry with scope
lib/agent/mcp/auth.ts       ported, registrationStatus removed
lib/agent/mcp/tools.ts      four tools
lib/rag/models.ts           model ids + dimension + thresholds
lib/rag/chunk.ts            heading-aware chunker
lib/rag/embed.ts            Workers AI embeddings
lib/rag/retrieve.ts         hybrid SQL, RRF, rerank, refusal, log
app/api/auth/[...all]/route.ts      Better Auth handler
app/sign-in/page.tsx + client.tsx   email → code → session
app/oauth/register/route.ts
app/oauth/token/route.ts
app/oauth/revoke/route.ts
app/auth-agents/page.tsx + actions.ts
app/api/mcp/route.ts
scripts/seed-evidence.ts
```

---

### Task 1: Neon schema, migration chain, test database

**Files:**
- Create: `lib/db/schema.ts`, `lib/db/client.ts`, `drizzle.config.ts`,
  `drizzle/0001_init.sql`, `.env.test.local` (git-ignored), `test/db-migration.test.ts`
- Modify: `package.json` (scripts), `.gitignore`

**Interfaces:**
- Consumes: `DATABASE_URL` from `.env.local`.
- Produces: `getDb(): NeonHttpDatabase<typeof schema>`; `schema` with tables
  `workspaces`, `workspaceMembers`, `savedArtifacts`, `workspaceContext`,
  `evidence`, `evidenceChunks`, `retrievalLogs`, `oauthClients`,
  `oauthAuthorizationCodes`, `oauthTokens`, `usageEvents`, plus Better Auth's
  `user`, `session`, `account`, `verification`.

- [ ] **Step 1: Create the test database**

Run (never echo the URL):
`node -e` script that parses `.env.local`, sets pathname `/neondb`, executes
`create database vantage_test` if absent. Write the same URL with
`pathname="/vantage_test"` to `.env.test.local` as `TEST_DATABASE_URL`.

- [ ] **Step 2: Write the failing migration test**

```ts
// test/db-migration.test.ts
import { neon } from "@neondatabase/serverless";
import { migrate } from "drizzle-orm/neon-http/migrator";
import { drizzle } from "drizzle-orm/neon-http";

const url = process.env.TEST_DATABASE_URL;
const it2 = url ? it : it.skip;

it2("applies migrations from empty and creates pgvector + tenant tables", async () => {
  const sql = neon(url!);
  await sql`drop schema public cascade; create schema public`;
  const db = drizzle(url!);
  await migrate(db, { migrationsFolder: "./drizzle" });
  const [{ ext }] = await sql`select count(*)::int as ext from pg_extension where extname = 'vector'`;
  expect(ext).toBe(1);
  const names = (await sql`select tablename from pg_tables where schemaname='public'`).map((r: any) => r.tablename);
  expect(names).toEqual(expect.arrayContaining(["workspaces", "evidence", "evidence_chunks", "oauth_tokens"]));
});
```

- [ ] **Step 3: Run it and watch it fail**

Run: `pnpm vitest run test/db-migration.test.ts`
Expected: FAIL — `./drizzle` missing / `vector` extension absent.

- [ ] **Step 4: Add dependencies and write the schema**

`pnpm add drizzle-orm@^0.45.4 better-auth zod` (zod exists) and
`pnpm add -D drizzle-kit tsx`.
`lib/db/schema.ts` declares the tables from the spec's data model, with
`import { vector } from "drizzle-orm/pg-core"` for
`evidenceChunks.embedding = vector("embedding", { dimensions: 768 })` and
`searchVector: tsvector` via `.generatedAlwaysAs(sql\`to_tsvector('english', coalesce(title,'') || ' ' || body)\`)`.
Indexes: `hnsw (embedding vector_cosine_ops) with (m=16, ef_construction=64)`
and GIN on `search_vector` — emitted by hand in the migration if drizzle-kit
does not support them.

- [ ] **Step 5: Generate and hand-edit the migration**

Run: `pnpm drizzle-kit generate --name init`
Prepend `create extension if not exists vector;` to `drizzle/0001_init.sql` and
append the HNSW index:
`create index evidence_chunks_embedding_hnsw on evidence_chunks using hnsw (embedding vector_cosine_ops) with (m=16, ef_construction=64);`

- [ ] **Step 6: Run the test and make it pass**

Run: `pnpm vitest run test/db-migration.test.ts`
Expected: PASS.

- [ ] **Step 7: Add scripts and commit**

`"db:generate": "drizzle-kit generate"`, `"db:migrate": "drizzle-kit migrate"`,
`"seed:evidence": "tsx scripts/seed-evidence.ts"`.
Commit: `feat(db): drizzle schema, pgvector migration, test database`.

---

### Task 2: Self-hosted Better Auth with email codes

**Files:**
- Create: `lib/auth/server.ts`, `lib/auth/email.ts`,
  `app/api/auth/[...all]/route.ts`, `app/sign-in/page.tsx`,
  `app/sign-in/sign-in-form.tsx`, `test/auth-otp.test.ts`
- Modify: `package.json` (add `better-auth`)

**Interfaces:**
- Produces: `getAuth()` returning the Better Auth instance;
  `sendSignInCode(to: string, code: string): Promise<void>`;
  `auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } })` and
  `auth.api.signInEmailOTP({ body: { email, otp } })` available for tests.

- [ ] **Step 1: Write the failing test**

```ts
// test/auth-otp.test.ts
import { getAuth } from "@/lib/auth/server";

it("stores a hashed verification row and signs in with the code", async () => {
  const auth = getAuth();
  await auth.api.sendVerificationOTP({ body: { email: "a@example.com", type: "sign-in" } });
  const code = lastSentCode();           // test helper capture
  const res = await auth.api.signInEmailOTP({ body: { email: "a@example.com", otp: code } });
  expect(res.user.email).toBe("a@example.com");
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm vitest run test/auth-otp.test.ts`
Expected: FAIL — cannot resolve `@/lib/auth/server`.

- [ ] **Step 3: Implement**

`lib/auth/email.ts` logs the code in dev (`console.info("[auth] code for <to>: <code>")`) only when
`NODE_ENV !== "production"`, and calls Resend when `RESEND_API_KEY` is set
through `fetch("https://api.resend.com/emails")`; if production and no key,
throw so no code is issued.

`lib/auth/server.ts` builds Better Auth lazily behind a `Proxy` (same pattern as
the reference's `lib/auth/server.ts`): `drizzleAdapter(getDb(), { provider: "pg" })`,
`emailOTP({ sendVerificationOTP })`, `session: { expiresIn: 60*60*24*30, cookieCache: { enabled: false } }`,
`advanced: { database: { generateId: () => crypto.randomUUID() } }`.

`app/api/auth/[...all]/route.ts`:
```ts
import { getAuth } from "@/lib/auth/server";
export const dynamic = "force-dynamic";
export const GET = (req: Request) => getAuth().handler(req);
export const POST = (req: Request) => getAuth().handler(req);
```

Sign-in page: a client component calls
`authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" })`, then
`authClient.signIn.emailOtp({ email, otp })`, then routes to `next` or
`/workspace`.

- [ ] **Step 4: Run the test and make it pass**

Run: `pnpm vitest run test/auth-otp.test.ts`
Expected: PASS. If Better Auth cannot use `neon-http`, stop and write the
fallback from spec D3.1 — do not fake the test.

- [ ] **Step 5: Commit**

`feat(auth): self-hosted Better Auth with email one-time codes`.

---

### Task 3: Workspace creation and the session principal

**Files:**
- Create: `lib/auth/workspace.ts`, `lib/auth/session.ts`,
  `test/workspace-signin.test.ts`
- Modify: `lib/auth/server.ts` (databaseHooks)

**Interfaces:**
- Produces: `ensureWorkspaceForUser(userId: string, email: string): Promise<string>`
  (workspace id, idempotent); `type SessionUser = { userId: string; email: string; workspaceId: string }`;
  `getSessionUser(req: Request): Promise<SessionUser | null>`.

- [ ] **Step 1: Write the failing test**

```ts
it("creates exactly one workspace for a first sign-in", async () => {
  const first = await ensureWorkspaceForUser("u1", "ada@example.com");
  const second = await ensureWorkspaceForUser("u1", "ada@example.com");
  expect(second).toBe(first);
  const rows = await sql`select id from workspaces where id = ${first}`;
  expect(rows).toHaveLength(1);
});
```

- [ ] **Step 2: Run it and watch it fail**

Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

`ensureWorkspaceForUser` in one batched `sql.transaction`: insert workspace
(`name` = email local part, `slug` = `localpart-<6 hex>`) on conflict do nothing;
insert `workspace_members` on conflict do nothing; `select` the membership.
Hook it from `databaseHooks.session.create.after`.

`getSessionUser` calls `getAuth().api.getSession({ headers: req.headers })`,
then selects the membership for that user; returns `null` if either is missing.

- [ ] **Step 4: Test, then commit**

`feat(auth): create a workspace on first sign-in and resolve the principal`.

---

### Task 4: Workspace authorization and artifacts over Neon

**Files:**
- Modify: `lib/workspace/access.ts`, `lib/workspace/index.ts`
- Create: `lib/workspace/neon-backend.ts`, `test/workspace-neon.test.ts`

**Interfaces:**
- Consumes: `getSessionUser`, `getDb`.
- Produces: `authorizeWorkspace(workspaceId: string, req?: Request)` unchanged
  shape; `neonArtifactsService: ArtifactsService`.

- [ ] **Step 1: Write the failing tests**

```ts
it("returns 401 without a session and 403 for another workspace", async () => {
  expect(await authorizeWorkspace(WS_A)).toEqual({ ok: false, status: 401 });
  expect(await authorizeWorkspace(WS_A, reqAs(WS_B_USER))).toEqual({ ok: false, status: 403 });
});
it("lists only the caller's artifacts", async () => {
  await createArtifact(WS_A, { lane: "gtm", title: "a", blocks: [] });
  await createArtifact(WS_B, { lane: "gtm", title: "b", blocks: [] });
  expect((await neonArtifactsService.list(WS_A)).map((x) => x.title)).toEqual(["a"]);
});
```

- [ ] **Step 2: Run and watch fail.**

- [ ] **Step 3: Implement**

`authorizeWorkspace` keeps the memory branch; with `DATABASE_URL` and no `req`
it resolves the request from `next/headers` cookies at the call site (routes pass
`req`). `neon-backend.ts` implements `list/count/create/delete` with
`workspace_id = $1` on every statement; `blocks` is JSONB validated by the
existing `parseBlocks`.

- [ ] **Step 4: Run the full existing workspace suite, then commit**

`feat(workspace): neon-backed artifacts and session authorization`.

---

### Task 5: OAuth client registration and redirect validation

**Files:**
- Create: `lib/agent/crypto.ts`, `lib/agent/oauth/redirect.ts`,
  `lib/agent/oauth/store.ts`, `app/oauth/register/route.ts`,
  `test/oauth-register.test.ts`
- Port source: `vantage-opennext@71c667a` `lib/agent/{crypto.ts,oauth/redirect.ts,oauth/store.ts}`,
  `app/oauth/register/route.ts`

**Interfaces:**
- Produces: `hashSecret(value, pepper)`, `randomToken(prefix, bytes)`;
  `isAllowedRedirectUri(value): value is string`; `normalizeRedirectUris(value): string[] | null`;
  `drizzleAgentStore(): AgentStore` with `createClient`, `findClient`, `touchClient`.

- [ ] **Step 1: Write the failing tests**

```ts
it.each(["javascript:alert(1)", "https://evil.test/cb#frag", "http://vantage.app/cb"])(
  "rejects %s", (uri) => expect(isAllowedRedirectUri(uri)).toBe(false));
it.each(["https://claude.ai/api/mcp/auth_callback", "http://localhost:33418/callback"])(
  "accepts %s", (uri) => expect(isAllowedRedirectUri(uri)).toBe(true));
it("registers a public client with no secret", async () => {
  const res = await POST(new Request("http://localhost:3000/oauth/register", {
    method: "POST", body: JSON.stringify({
      client_name: "Claude Code",
      redirect_uris: ["http://localhost:33418/callback"],
      token_endpoint_auth_method: "none",
    }),
  }));
  expect(res.status).toBe(201);
  const body = await res.json();
  expect(body.client_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(body.client_secret).toBeUndefined();
});
```

- [ ] **Step 2: Run and watch fail.**

- [ ] **Step 3: Implement by porting**

Copy the three `lib` files; delete every registration/claim/assertion import and
field. `createClient` inserts `client_id` (uuid), `client_name`, `redirect_uris`.
The route validates with zod, calls `normalizeRedirectUris`, returns `201` with
`{ client_id, client_name, redirect_uris, token_endpoint_auth_method: "none" }`,
and `400` with an RFC 6749 error body otherwise. Rate-limit per hashed IP
(3/min) with a `usage_events` count.

- [ ] **Step 4: Pass, then commit**

`feat(oauth): dynamic client registration and redirect validation`.

---

### Task 6: Authorize and consent

**Files:**
- Create: `lib/agent/oauth/pkce.ts`, `lib/agent/oauth/flow.ts`,
  `app/auth-agents/page.tsx`, `app/auth-agents/actions.ts`,
  `test/oauth-authorize.test.ts`
- Port source: `lib/agent/oauth/{pkce.ts,flow.ts}`, `app/auth-agents/{page.tsx,actions.ts}`

**Interfaces:**
- Consumes: `getSessionUser`, `drizzleAgentStore`.
- Produces: `readAuthorizeRequest(url): AuthorizeRequest`;
  `validateAuthorizeRequest(req, store): Promise<AuthorizeValidation>`;
  `issueAuthorizationCode(...)`; `verifyPkce(verifier, challenge)`.

- [ ] **Step 1: Write the failing tests**

```ts
it("redirects to sign-in when there is no session, preserving the request", async () => {
  const res = await GET(authorizeUrl({ clientId, redirectUri, challenge }));
  expect(res.status).toBe(307);
  expect(res.headers.get("location")).toContain("/sign-in?next=");
});
it("rejects a PKCE challenge that is not S256", async () => {
  const res = await GET(authorizeUrl({ challengeMethod: "plain" }));
  expect((await res.json()).error).toBe("invalid_request");
});
```

- [ ] **Step 2: Run and watch fail.**

- [ ] **Step 3: Implement**

Port the flow; remove every `registrationId`, `claim`, and `assertion` branch.
`GET` returns a rendered consent page listing client name and exactly the
scopes that intersect `AGENT_SCOPES`. `POST` (server action) inserts the code
(`code_hash`, `expires_at = now() + 600s`) and redirects with `code` + `state`.

- [ ] **Step 4: Pass, then commit**

`feat(oauth): authorize with session and explicit consent`.

---

### Task 7: Token exchange, rotation, revocation

**Files:**
- Create: `app/oauth/token/route.ts`, `app/oauth/revoke/route.ts`,
  `test/oauth-token.test.ts`
- Port source: same paths in the reference

**Interfaces:**
- Produces: `exchangeAuthorizationCode`, `refreshAccessToken`, `revokeToken`
  from `lib/agent/oauth/flow.ts`; tokens as in spec D3.7.

- [ ] **Step 1: Write the failing tests**

```ts
it("exchanges a code once and rejects the replay", async () => {
  const first = await tokenRequest({ grant_type: "authorization_code", code, code_verifier });
  expect(first.status).toBe(200);
  const replay = await tokenRequest({ grant_type: "authorization_code", code, code_verifier });
  expect(replay.status).toBe(400);
  expect((await replay.json()).error).toBe("invalid_grant");
});
it("revokes the family when a rotated refresh token is reused", async () => {
  const a = await refresh(oldRefresh);
  const reuse = await refresh(oldRefresh);
  expect(reuse.status).toBe(400);
  const after = await refresh(a.refresh_token);
  expect(after.status).toBe(400);       // family revoked
});
```

- [ ] **Step 2: Run and watch fail.**

- [ ] **Step 3: Implement**

Port. Rotation is one batched write: mark old `revoked_at`, insert new with
`rotated_from`. On reuse, revoke every token sharing the original `rotated_from`
root. Responses carry `Cache-Control: no-store`, `Pragma: no-cache`.

- [ ] **Step 4: Pass, then commit**

`feat(oauth): token exchange with refresh rotation and revocation`.

---

### Task 8: MCP transport and bearer authentication

**Files:**
- Create: `lib/agent/mcp/protocol.ts`, `lib/agent/mcp/auth.ts`,
  `app/api/mcp/route.ts`, `test/mcp-transport.test.ts`
- Port source: same paths in the reference

**Interfaces:**
- Produces: `handleMcpMessage`, `authenticateMcpRequest`, `McpTool`.

- [ ] **Step 1: Write the failing tests**

```ts
it("challenges without a bearer", async () => {
  const res = await POST(new Request("http://localhost:3000/api/mcp", { method: "POST", body: "{}" }));
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate"))
    .toContain('resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource"');
});
it("answers initialize and tools/list", async () => {
  const init = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, token);
  expect(init.result.serverInfo.name).toBe("vantage");
  const list = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" }, token);
  expect(list.result.tools.map((t: any) => t.name).sort())
    .toEqual(["draft_reply", "get_workspace_context", "list_saved_artifacts", "search_evidence"]);
});
```

- [ ] **Step 2: Run and watch fail.**

- [ ] **Step 3: Implement**

Port `protocol.ts` and `auth.ts`; delete `registrationStatus`. Route: `POST`
only, `authenticateMcpRequest` first, then `handleMcpMessage`; every tool scoped
by `token.workspaceId`, never by params.

- [ ] **Step 4: Pass, then commit**

`feat(mcp): Streamable HTTP transport behind opaque bearer tokens`.

---

### Task 9: The four tools

**Files:**
- Create: `lib/agent/mcp/tools.ts`, `test/mcp-tools.test.ts`
- Port source: `lib/agent/mcp/tools.ts` (structure only)

**Interfaces:**
- Consumes: `getDb`, `retrieve` (Task 11), `DRAFT_MODEL`.
- Produces: `agentTools(): McpTool[]` with `{ name, scope, inputSchema, handler }`.

- [ ] **Step 1: Write the failing tests**

```ts
it("keeps drafts behind vantage.draft", async () => {
  const res = await toolCall("draft_reply", { evidenceId: EV }, readOnlyToken);
  expect(res.isError).toBe(true);
  expect(res.content[0].text).toContain("vantage.draft");
});
it("never returns another workspace's artifact", async () => {
  const res = await toolCall("list_saved_artifacts", {}, tokenFor(WS_A));
  expect(res.structuredContent.artifacts.every((a: any) => a.workspaceId === WS_A || a.workspaceId === undefined)).toBe(true);
});
```

- [ ] **Step 2: Run and watch fail.**

- [ ] **Step 3: Implement**

Handlers take `(input, ctx: { workspaceId, userId, scopes })`. `search_evidence`
calls `retrieve`; `draft_reply` refuses without `vantage.draft`, then calls
Workers AI with the retrieved passages; `get_workspace_context` returns the row
or `{ configured: false }`; `list_saved_artifacts` reads the table. Every
response carries `structuredContent`.

- [ ] **Step 4: Pass, then commit**

`feat(mcp): four workspace-scoped tools`.

---

### Task 10: Chunking, embeddings, seed script

**Files:**
- Create: `lib/rag/models.ts`, `lib/rag/chunk.ts`, `lib/rag/embed.ts`,
  `scripts/seed-evidence.ts`, `test/rag-chunk.test.ts`

**Interfaces:**
- Produces: `chunkDocument({ title, body }): Chunk[]` with
  `{ ordinal, headingPath, text, tokens }`; `embedTexts(texts: string[]): Promise<number[][]>`;
  `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS = 768`.

- [ ] **Step 1: Write the failing test**

```ts
it("splits on headings and keeps the heading path", () => {
  const chunks = chunkDocument({ title: "T", body: "# A\nalpha\n## B\nbeta" });
  expect(chunks.map((c) => c.headingPath)).toEqual(["A", "A › B"]);
});
it("chunks a document with no headings", () => {
  const chunks = chunkDocument({ title: "T", body: "word ".repeat(900) });
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks[0].headingPath).toBe("");
});
```

- [ ] **Step 2: Run and watch fail.**

- [ ] **Step 3: Implement**

`chunk.ts`: split on `^#{1,6} `, accumulate to ≤ 400 tokens, 15% overlap by
carrying the last sentence. `embed.ts`: `env.AI.run(model, { text })`, batch 50.
`seed-evidence.ts`: reads `test/fixtures/rag/*.json`, inserts `evidence` +
chunks, then embeds and updates; idempotent on `(workspace_id, source,
external_id, content_hash)`; accepts `--workspace <uuid>`.

- [ ] **Step 4: Pass, then commit**

`feat(rag): heading-aware chunking, embeddings and the seed script`.

---

### Task 11: Hybrid retrieval, RRF, rerank, refusal, log

**Files:**
- Create: `lib/rag/retrieve.ts`, `test/rag-retrieval.test.ts`,
  `test/fixtures/rag/golden.json`, `test/rag-golden.test.ts`

**Interfaces:**
- Produces: `retrieve(input: { workspaceId: string; query: string; limit?: number }): Promise<RetrievalResult>`
  where `RetrievalResult = { passages: Passage[]; refused: boolean; reason?: string; rerank: "ok" | "skipped"; dense: "ok" | "skipped" }`;
  `Passage = { evidenceId: string; ordinal: number; headingPath: string; text: string; score: number; citation: string }`.

- [ ] **Step 1: Write the failing tests**

```ts
it("fuses lexical and dense ranks with k=60", () => {
  expect(rrf([["a", "b"], ["b", "c"]])).toEqual([
    { id: "b", score: 1 / 61 + 1 / 62 }, { id: "a", score: 1 / 61 }, { id: "c", score: 1 / 62 },
  ]);
});
it("refuses an unseeded workspace", async () => {
  const res = await retrieve({ workspaceId: WS_EMPTY, query: "pricing" });
  expect(res.refused).toBe(true);
  expect(res.reason).toBe("no_evidence");
});
it("finds CVE-2024-1234 lexically", async () => {
  const res = await retrieve({ workspaceId: WS, query: "CVE-2024-1234" });
  expect(res.passages[0].text).toContain("CVE-2024-1234");
});
```

- [ ] **Step 2: Run and watch fail.**

- [ ] **Step 3: Implement**

Two SQL statements (workspace-filtered), each `limit 50`:
`select id, ts_rank(search_vector, plainto_tsquery('english', $2)) as rank … order by rank desc limit 50`
and `select id, 1 - (embedding <=> $2::vector) as score … order by embedding <=> $2::vector limit 50`.
Fuse with `rrf(lists, k=60)`, take 20, rerank via `env.AI.run("@cf/baai/bge-reranker-base", { query, contexts })`,
return 8, refuse when `iterations[0].score < REFUSAL_THRESHOLD`. On AI failure,
degrade as the spec says. Insert one `retrieval_logs` row (query hash, not text).

- [ ] **Step 4: Pass, then commit**

`feat(rag): hybrid retrieval with RRF, reranking and refusal`.

---

### Task 12: `auth.md`, metadata, config gates

**Files:**
- Modify: `lib/agent/oauth/metadata.ts`, `lib/agent/config.ts`,
  `app/auth.md/route.ts`, `.env.example` if present
- Create: `test/auth-md.test.ts`

**Interfaces:**
- Produces: `authMarkdown(origin)` with no anonymous section; AS metadata with
  no `agent_auth`; `agentRegistrationEnabled()` false in production unless both
  `AGENT_REGISTRATION_ENABLED=true` and a non-empty `AGENT_TOKEN_PEPPER`.

- [ ] **Step 1: Write the failing test**

```ts
it("documents sign-in, not anonymous registration", () => {
  const md = authMarkdown("https://vantage.test");
  expect(md).toContain("email code");
  expect(md).not.toMatch(/anonymous/i);
  expect(md).not.toMatch(/claim_token/);
});
it("fails closed in production without a pepper", () => {
  expect(agentRegistrationEnabled({ NODE_ENV: "production", AGENT_REGISTRATION_ENABLED: "true" })).toBe(false);
});
```

- [ ] **Step 2: Run and watch fail.**

- [ ] **Step 3: Implement, then run the full suite**

Rewrite the document; delete `AGENT_PRE_CLAIM_*`, trial constants and claim
paths from `config.ts`; remove `agent_auth` from AS metadata.

- [ ] **Step 4: Commit**

`feat(auth): auth.md and metadata match the human-first flow`.

---

### Task 13: Verification and PR

- [ ] **Step 1:** `pnpm typecheck && pnpm test && pnpm build` — all green.
- [ ] **Step 2:** Run the integration suite with `TEST_DATABASE_URL` set and
  record in the PR that it ran.
- [ ] **Step 3:** Commit, push to `github.int.exe.xyz`, open the PR against
  `main`, delete the branch after merge.

---

## Self-review

- Spec coverage: identity (T2, T3), OAuth (T5–T7), MCP (T8, T9), retrieval
  (T10, T11), workspace seam (T4), docs/gates (T12), verification (T13).
- Types: `AgentStore`, `TokenRecord`, `McpTool`, `Principal` names are fixed in
  T5/T8 and reused verbatim later.
- Review Focus lines each have an owning test: 1→T8, 2→T5, 3→T4/T9/T11,
  4→T7, 5→T11.
