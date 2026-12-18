# Chat-First Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn `/workspace` into a text-only streaming chat with onboarding/profile memory, a RAG retrieval tool, and an SEO lane backed by a reviewed DataForSEO router, decision model, durable text approvals, and a capped live adapter.

**Architecture:** Keep the existing vinext Worker routes. Add workspace-scoped chat stores (memory for tests/local, Neon behind a pending migration), pure profile/prompt helpers, AI SDK 7 chat tools, and a tiered DataForSEO module (templates → embedding shortlist → Jev/OpenJev decision → bounded default DeepSeek planner through the Neon AI Gateway). A thin API route authenticates, handles plain-text approve/deny replies, and streams DeepSeek through the Neon AI Gateway. Replace the workspace dashboard UI with one client `useChat` surface shared by all lane routes.

**Tech Stack:** AI SDK `ai@7.1.10`, `@neon/ai-sdk-provider@1.9.2`, add `@ai-sdk/react@4.0.206`, DeepSeek `deepseek-v4-1-flash-1017`, decision model `typesafeai-jev-1-14-0` (alternate `openjev-qwen35-4b`), Neon Postgres via Drizzle HTTP driver, existing `lib/rag`, vitest, vinext/Vite 8.

**Spec:** `docs/superpowers/specs/2026-12-17-chat-workspace-design.md`

## Global Constraints

- AI SDK messages are `UIMessage.parts`; server uses `streamText`, `convertToModelMessages`, `stopWhen: stepCountIs(5)`, and `toUIMessageStream` + `createUIMessageStreamResponse` with `result.stream`.
- Chat model is DeepSeek `deepseek-v4-1-flash-1017` through the existing `lib/ai/neon-gateway.ts` provider; no new provider SDKs or keys.
- Decision model default `typesafeai-jev-1-14-0`, alternate `openjev-qwen35-4b`, via `neon.decisionModel` + `experimental_decide`; optional env `VANTAGE_DECISION_MODEL`.
- New schema SQL lives only in `drizzle/pending/0008_chat.sql`; `drizzle/meta/_journal.json` stays untouched. No production deploy, secret change, or applied migration.
- **Blocking deploy order:** `drizzle/pending/0008_chat.sql` must be separately approved and applied to the target database **before** this branch is merged or deployed. Once `DATABASE_URL` is set, every chat request reads the new `workspace_context` columns and page/chat reads and writes `workspace_messages` and `workspace_chat_approvals`; without migration 0008, `/workspace` chat fails (HTTP 500). Applying the migration (moving it to `drizzle/0008_chat.sql` and adding its journal entry) is a separate approved step; do not apply it as part of this branch.
- `VANTAGE_DATAFORSEO_DAILY_CAP_USD` must be a positive finite number; unset, zero, negative, or invalid fails closed before any DataForSEO request.
- Only the `seo` lane registers `seo_research`; GEO/Content/GTM get chat + profile + `retrieve_workspace_knowledge` only.
- DataForSEO live adapter follows the official v3 MCP server's `api_request` contract (`dataforseo/mcp-server-typescript`, `dataforseo-mcp-server`): JSON `data` array body, Basic auth from `DATAFORSEO_USERNAME`/`DATAFORSEO_PASSWORD`, standard `/v3/...` paths (noAiMode), bounded response shaping. Use `npx -y dataforseo-mcp-server@latest docs search <path>` during implementation to verify endpoint fields from docs only; never spawn stdio MCP in the Worker or make live paid requests in tests.
- All tool execution and storage are workspace-scoped from `authorizeWorkspace()`; workspace ids in tool inputs are never trusted.
- Never log message content, tokens, credentials, or raw provider bodies; never print secrets.
- No live DataForSEO/network calls in tests; inject fakes/mocks. Run `pnpm exec vitest run test/<file>.test.ts`, `pnpm typecheck`, and `pnpm build`.
- Profile mapping: `workspace_context.product` = product description, `audience` = target customer, `competitors[]`, `topics[]` = keywords; new nullable `website`, `communities[]`, `market`. Onboarding complete when `product` and `audience` are non-empty; profile patches merge non-empty values only.

## Review Focus

1. User sends `approve`/`deny` with no pending approval — must be ordinary chat with no approval side effect.
2. Reload or duplicate/concurrent approval reply — must not execute DataForSEO twice; second resolve is a no-op/conflict.
3. `VANTAGE_DATAFORSEO_DAILY_CAP_USD` missing/zero/invalid/exceeded — must fail closed with zero provider requests.
4. Partial/empty onboarding patch — must not erase existing profile fields or mark incomplete profile complete.
5. Retrieval refusal or missing evidence — must return citations `[]` + refusal reason honestly, never fabricate SEO/GEO facts; other-workspace ids must be rejected.

---

### Task 1: Chat schema and pending migration 0008

**Files:**
- Modify: `lib/db/schema.ts` (workspaceContext around line 173; add tables near evidence/approvals)
- Create: `drizzle/pending/0008_chat.sql`
- Test: `test/chat-migration.test.ts`

**Interfaces:**
- Produces Drizzle tables `workspaceMessages`, `workspaceChatApprovals` and `workspaceContext` columns `website`, `communities`, `market` used by later tasks.
- Consumes existing `workspaces` table FK.

- [ ] **Step 1: Write the failing test**

`test/chat-migration.test.ts` reads `drizzle/pending/0008_chat.sql`, uses the existing `sqlColumns` pattern from `test/exemplar-schema-alignment.test.ts`, and asserts:
- `CREATE TABLE "workspace_messages"` columns equal `Object.values(getTableColumns(workspaceMessages)).map(c => c.name)` and include `workspace_id`, `lane`, `role`, `parts`, `created_at`.
- `CREATE TABLE "workspace_chat_approvals"` columns equal `getTableColumns(workspaceChatApprovals)` and include `estimate_usd`, `status`, `input`, `result`.
- SQL contains `ALTER TABLE "workspace_context" ADD COLUMN "website" text;`, `... "communities" text[];`, `... "market" text;`.
- `drizzle/meta/_journal.json` does not contain `0008_chat` or `workspace_messages`.
- `workspace_messages` SQL has a `CREATE INDEX` on `("workspace_id", "created_at")` and cascade FK to `workspaces`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/chat-migration.test.ts`
Expected: FAIL because `drizzle/pending/0008_chat.sql` and the new tables/columns do not exist.

- [ ] **Step 3: Implement schema + pending SQL**

Add to `workspaceContext`: nullable `website: text("website")`, `communities: text("communities").array()`, `market: text("market")`.
Add `workspaceMessages` (`workspace_messages`): `id uuid pk defaultRandom`, `workspaceId` FK cascade, `lane text notNull`, `role text notNull`, `parts jsonb notNull default []`, `createdAt` timestamptz defaultNow; index `workspace_messages_workspace_created_idx(workspace_id, created_at)`.
Add `workspaceChatApprovals` (`workspace_chat_approvals`): `id uuid pk defaultRandom`, `workspaceId` FK cascade, `messageId text notNull`, `toolCallId text notNull`, `input jsonb notNull`, `estimateUsd real notNull`, `status text notNull default 'pending'`, `createdAt` timestamptz defaultNow, `decidedAt` timestamptz nullable, `result jsonb`; index `workspace_chat_approvals_workspace_status_idx(workspace_id, status, created_at)`.
Write matching `drizzle/pending/0008_chat.sql` in drizzle-kit style (tabs, quoted identifiers, separate ALTER TABLE FK/index statements); do not touch the journal.

- [ ] **Step 4: Run test + typecheck, then commit**

Run: `pnpm exec vitest run test/chat-migration.test.ts && pnpm typecheck`
Expected: PASS and no type errors.
Commit: `git add lib/db/schema.ts drizzle/pending/0008_chat.sql test/chat-migration.test.ts && git commit -m "feat(chat): add chat message and approval schema as pinned pending migration"`

---

### Task 2: Profile helpers and profile store

**Files:**
- Create: `lib/chat/profile.ts`
- Create: `lib/chat/profile-store.ts`
- Test: `test/chat-profile.test.ts`

**Interfaces:**
- Produces:
  - `type WorkspaceProfile = { product: string | null; audience: string | null; competitors: string[]; communities: string[]; topics: string[]; website: string | null; market: string | null; updatedAt: string | null }`
  - `type WorkspaceProfilePatch = Partial<Pick<WorkspaceProfile, "product"|"audience"|"competitors"|"communities"|"topics"|"website"|"market">>`
  - `isProfileComplete(profile: WorkspaceProfile | null): boolean`
  - `cleanProfilePatch(patch: WorkspaceProfilePatch): WorkspaceProfilePatch` (trim strings, drop empty, trim/filter arrays, dedupe arrays)
  - `profilePromptBlock(profile: WorkspaceProfile | null): string`
  - `seoDefaults(profile: WorkspaceProfile | null): { site?: string; market?: string }`
  - `ProfileStore { get(workspaceId): Promise<WorkspaceProfile | null>; merge(workspaceId, patch): Promise<WorkspaceProfile>; reset?(): void }`, `memoryProfileStore`, `getProfileStore()`
- Consumes `memoryBackend()` from `lib/workspace/access.ts`, `getDb()` + `workspaceContext` from Task 1.

- [ ] **Step 1: Write the failing test**

`test/chat-profile.test.ts`:
- `cleanProfilePatch({ product: "  Tracker ", audience: "", competitors: [" Acme ", "", "Acme"], website: " https://example.com " })` returns `{ product: "Tracker", competitors: ["Acme"], website: "https://example.com" }` (empty audience omitted).
- `isProfileComplete` false for null/empty, true once both `product` and `audience` are non-empty.
- `profilePromptBlock(profile)` includes product/audience/competitors/communities/topics/website/market; null profile includes `not set` + onboarding instruction.
- `seoDefaults({ ...profile, website: "https://example.com", market: "us" })` returns site `https://example.com` (host vs full URL decision: keep trimmed website string) and market `us`; missing returns `{}`.
- memory store: merge is workspace-scoped; merging `{ product: "X" }` then `{ audience: "Y" }` keeps both; merging `{ product: "" }` keeps `"X"`; `reset()` clears.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/chat-profile.test.ts`
Expected: FAIL cannot resolve modules.

- [ ] **Step 3: Implement profile helpers and stores**

Implement helpers exactly as above. `getProfileStore()` returns `memoryProfileStore` when `memoryBackend()` (or `VANTAGE_INTERVIEW_BACKEND === "memory"`), otherwise Neon-backed store reading/upserting `workspaceContext` with `onConflictDoUpdate` preserving omitted fields; throw `"Profile store is not configured"` when no DB env. Export `resetMemoryProfileStore()`.

- [ ] **Step 4: Run test to verify it passes, then commit**

Run: `pnpm exec vitest run test/chat-profile.test.ts`
Expected: PASS.
Commit: `git add lib/chat/profile.ts lib/chat/profile-store.ts test/chat-profile.test.ts && git commit -m "feat(chat): add workspace profile helpers and store"`

---

### Task 3: Message and approval stores

**Files:**
- Create: `lib/chat/message-store.ts`
- Create: `lib/chat/approval-store.ts`
- Create: `lib/dataforseo/types.ts`
- Test: `test/chat-stores.test.ts`

**Interfaces:**
- `ChatLane = "gtm" | "seo" | "geo" | "content"` (reuse `SavedArtifactLane` from `lib/workspace/lanes.ts`).
- `lib/dataforseo/types.ts` defines the shared SEO types before stores/router: `SeoCapabilityId = "keyword_gap" | "keyword_volume" | "serp_snapshot" | "backlink_profile" | "referring_domain_pull"`, `SeoResearchRequest = { question: string; site: string; market: string; capability?: string }`, `SeoResearchPlan = { capabilities: SeoCapabilityId[]; estimateUsd: number; tier: 1|2|3|4; reason: string }`.
- `MessageStore { list(workspaceId, limit?: number): Promise<StoredChatMessage[]>; append(workspaceId, messages): Promise<void>; reset?(): void }`; `StoredChatMessage = { id; workspaceId; lane: ChatLane; role: "user"|"assistant"|"system"; parts: unknown[]; createdAt: string }`; default limit 50, returned oldest→newest.
- `ApprovalStore { create(workspaceId, input): Promise<ChatApproval>; findPending(workspaceId): Promise<ChatApproval | null>; decide(workspaceId, id, decision: "approve"|"deny"): Promise<ChatApproval>; markExecuted(workspaceId, id, result): Promise<ChatApproval>; markFailed(workspaceId, id): Promise<void>; reset?(): void }`.
- `ChatApproval = { id; workspaceId; messageId; toolCallId; input: { request: SeoResearchRequest; plan: SeoResearchPlan }; estimateUsd: number; status: "pending"|"approved"|"denied"|"executed"|"failed"; createdAt; decidedAt?; result? }` (import the shared types from `lib/dataforseo/types.ts`).
- `getMessageStore()` and `getApprovalStore()` choose memory when `memoryBackend()`, else Neon Drizzle stores against Task 1 tables; memory resets exported for tests.

- [ ] **Step 1: Write the failing test**

`test/chat-stores.test.ts`:
- messages: append returns via list; list only own workspace; list returns last `limit` in ascending creation order; memory reset.
- approvals: create sets `status: "pending"`; `findPending` workspace-scoped; `decide("deny")` sets `status: "denied"`, `decidedAt`; deciding a non-pending row throws `"Approval is not pending"` (covers duplicate/concurrent reply); approving then `markExecuted` sets `status: "executed"` + result; `markFailed` sets failed; other workspace cannot find/decide.
- store selection: with `VANTAGE_BACKEND=memory`, `getMessageStore()`/`getApprovalStore()` return memory; without DB env and non-memory, getters throw clear `not configured` error.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/chat-stores.test.ts`
Expected: FAIL modules not found.

- [ ] **Step 3: Implement memory + Neon stores**

Memory implementations use `Map`s keyed by workspace. Neon implementations use `getDb()` with `workspaceMessages`/`workspaceChatApprovals`; list order `asc(createdAt), asc(id)` with limit slice; decide uses conditional update (`where id, workspaceId, status='pending'`) and throws if no row returned; markExecuted/markFailed guard workspace. No interactive transactions.

- [ ] **Step 4: Run test to verify it passes, then commit**

Run: `pnpm exec vitest run test/chat-stores.test.ts`
Expected: PASS.
Commit: `git add lib/chat/message-store.ts lib/chat/approval-store.ts lib/dataforseo/types.ts test/chat-stores.test.ts && git commit -m "feat(chat): add workspace message and approval stores"`

---

### Task 4: Decision adapter, SEO capability table, and tiered router

**Files:**
- Create: `lib/ai/decision.ts`
- Create: `lib/dataforseo/capabilities.ts`
- Create: `lib/dataforseo/router.ts`
- Test: `test/dataforseo-router.test.ts`

**Interfaces:**
- `decideChoice({ modelId?, state, question: { instructions, criteria } }): Promise<string>` — calls `experimental_decide({ model: neon.decisionModel(modelId ?? process.env.VANTAGE_DECISION_MODEL ?? "typesafeai-jev-1-14-0"), state: [{ type:"json", value: state }], questions: { answer: { type:"choice", instructions, criteria } } })`; returns `answers.answer.choice`; throws on refusal/unknown choice.
- `SeoCapabilityId` and `SeoResearchRequest` / `SeoResearchPlan` imported from `lib/dataforseo/types.ts` (created in Task 3; re-export from router for convenience).
- `SEO_CAPABILITIES: Record<SeoCapabilityId, { id; endpoint; description; estimateUsd: 0.05 }>` with exact paths from the spec ADR: `/v3/dataforseo_labs/google/domain_intersection/live`, `/v3/keywords_data/google_ads/search_volume/live`, `/v3/serp/google/organic/live/advanced`, `/v3/backlinks/backlinks/live`, `/v3/backlinks/referring_domains/live`; `estimateRouteUsd(ids)` sums estimates (minimum 0.05 for non-empty route).
- `class SeoResearchUnsupportedError extends Error`
- `planSeoResearch(request, deps?): Promise<SeoResearchPlan>` with `deps = { embed?, decideChoice?, planNovel? }`, defaults `embedTexts` from `lib/rag/embed.ts`, `decideChoice` from `lib/ai/decision.ts`.

- [ ] **Step 1: Write the failing test**

`test/dataforseo-router.test.ts` (all model/embedding/planner deps mocked, no network):
- explicit valid `capability: "serp_snapshot"` → tier 1, one capability, estimate 0.05; invalid explicit capability throws `SeoResearchUnsupportedError`.
- question `"keyword gap for example.com"` / `"backlink profile"` → tier 1 template match.
- novel question with mocked `embed` returning vectors and `decideChoice` returning `"serp_snapshot"` → tier 3, shortlist contains capability, estimate 0.05.
- `decideChoice` returns unusable/throws and mocked `planNovel` returns `["keyword_gap","serp_snapshot"]` → tier 4, estimate 0.10, reason non-empty.
- `planNovel` returns `[]` or absent → throws `SeoResearchUnsupportedError`.
- capability table test asserts all five paths and descriptions non-empty; no GEO capabilities in the SEO table.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/dataforseo-router.test.ts`
Expected: FAIL modules not found.

- [ ] **Step 3: Implement decision adapter, capability table, router tiers**

Template matching normalizes lower-case question/alias tokens; tier 2 computes cosine similarity of question vs capability descriptions with injected `embed`; tier 3 passes top 3 shortlist criteria to `decideChoice`; tier 4 uses an injected `planNovel` or a bounded default DeepSeek structured-output planner through the Neon AI Gateway, validates returned ids against the table, dedupes, and rejects empty. Estimates come only from the table.

- [ ] **Step 4: Run test to verify it passes, then commit**

Run: `pnpm exec vitest run test/dataforseo-router.test.ts`
Expected: PASS.
Commit: `git add lib/ai/decision.ts lib/dataforseo/capabilities.ts lib/dataforseo/router.ts test/dataforseo-router.test.ts && git commit -m "feat(seo): add decision adapter and tiered DataForSEO router"`

---

### Task 5: DataForSEO live client, budget cap, and observation persistence

**Files:**
- Create: `lib/dataforseo/client.ts`
- Create: `lib/dataforseo/usage.ts`
- Create: `lib/dataforseo/persist.ts`
- Test: `test/dataforseo-client.test.ts`, `test/dataforseo-usage.test.ts`, `test/dataforseo-persist.test.ts`

**Interfaces:**
- `runDataForSeoCapability({ capability, site, market, question }, deps?)` → `{ observations: DataForSeoObservation[]; costUsd: number }`; `DataForSeoObservation = { summary; sourceUrl; observedAt; capability: SeoCapabilityId; costUsd: number }`; uses `POST https://api.dataforseo.com${endpoint}`, Basic auth from `DATAFORSEO_USERNAME`/`DATAFORSEO_PASSWORD`, JSON body array, bounds ≤8 observations, summary ≤400 chars, sourceUrl must be http(s) else fallback, throws clear error on missing creds/status/parse.
- `resolveDataForSeoDailyCapUsd(env?)`: positive finite number or throws `"VANTAGE_DATAFORSEO_DAILY_CAP_USD must be a positive number"`.
- `assertDataForSeoBudget(workspaceId, estimateUsd, deps?)`: reads cap, reads spent today (injectable `spentTodayUsd`; default sums today's `usage_events` kind `dataforseo.usage` meta `costUsd` for workspace), throws `"DataForSEO daily cap exceeded"` when `spent + estimate > cap`.
- `recordDataForSeoUsage(workspaceId, { capability, estimateUsd, costUsd }, deps?)`: inserts `usageEvents` `{ workspaceId, kind: "dataforseo.usage", meta: { provider: "dataforseo", capability, estimateUsd, costUsd } }` (injectable `record` for tests).
- `persistSeoObservations(workspaceId, observations, deps?)`: maps each observation to an evidence document `{ source: "dataforseo:<capability>", externalId: sha256(source+':'+capability+':'+sourceUrl+':'+observedAt), contentHash: sha256(summary), title, url, body: summary, retrievedAt: observedAt, publishedAt: null, expiresAt: observedAt + 7d }`, chunks via `chunkDocument`, embeds/chunks when AI binding exists, and persists through injectable `saveEvidence` default DB (`evidence` + `evidenceChunks` upsert on identity).

- [ ] **Step 1: Write the failing tests**

- `test/dataforseo-client.test.ts`: mocked `fetchImpl` captures URL/headers; assert endpoint URL from capability, `Authorization` equals `Basic base64(user:pass)`, body is array, observations ≤8 and summary ≤400; missing basic auth throws before fetch; non-2xx rejects; fetch not called with credentials in URL/logs.
- `test/dataforseo-usage.test.ts`: cap env cases: undefined, `""`, `"0"`, `"-1"`, `"abc"`, `"NaN"` throw; `"2.5"` returns 2.5; budget check fails when spent+estimate > cap and does not call provider/record; passes under cap; `recordDataForSeoUsage` writes kind `dataforseo.usage` with provider/capability/estimateUsd/costUsd.
- `test/dataforseo-persist.test.ts`: deterministic ids/hashes for same observation, distinct for different summary/source; source starts `dataforseo:`; `retrievedAt`/`expiresAt` derived from `observedAt`; `saveEvidence` called once per observation with workspace id and chunk boundaries valid (delegate `chunkDocument`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm exec vitest run test/dataforseo-client.test.ts test/dataforseo-usage.test.ts test/dataforseo-persist.test.ts`
Expected: FAIL modules not found.

- [ ] **Step 3: Verify endpoint docs via MCP CLI, then implement client, cap/usage, and persistence**

Run `npx -y dataforseo-mcp-server@latest docs search <endpoint-path> --need-code-example` for each of the five capability paths and use the documented request/response fields (docs only, no API spend). Implement the client with injectable deps matching the `api_request` contract; no secret logging; shape provider result rows defensively.

- [ ] **Step 4: Run tests to verify they pass, then commit**

Run: `pnpm exec vitest run test/dataforseo-client.test.ts test/dataforseo-usage.test.ts test/dataforseo-persist.test.ts`
Expected: PASS.
Commit: `git add lib/dataforseo/client.ts lib/dataforseo/usage.ts lib/dataforseo/persist.ts test/dataforseo-client.test.ts test/dataforseo-usage.test.ts test/dataforseo-persist.test.ts && git commit -m "feat(seo): add DataForSEO client, spend cap, and evidence persistence"`

---

### Task 6: Chat tools (profile, retrieval, SEO approval request)

**Files:**
- Create: `lib/chat/tools.ts`
- Test: `test/chat-tools.test.ts`

**Interfaces:**
- `createChatTools(input: { workspaceId: string; lane: ChatLane; profileStore?; approvalStore?; retrieve?; routerDeps?; messageId? }): Promise<ToolSet>` using `tool` from `ai` + zod `inputSchema`.
- Tools returned:
  - `save_workspace_profile`: optional patch fields (`product`, `audience`, `competitors`, `communities`, `topics`, `website`, `market` strings/string arrays); executes `profileStore.merge(workspaceId, cleanProfilePatch(input))`; returns saved profile.
  - `retrieve_workspace_knowledge`: `{ query: string (1..2000), limit?: int 1..20 }`; executes injected/default `retrieve({ workspaceId, query, limit })`; returns `{ passages, refused, reason }`.
  - `seo_research` (only `lane === "seo"`): `{ question: string, site?: string, market?: string }`; resolves site/market from args or profile via `seoDefaults`; missing site/market returns a tool error asking for it without creating approval; otherwise `planSeoResearch`, then `approvalStore.create(workspaceId, { messageId, toolCallId: options.toolCallId ?? crypto.randomUUID(), input: { request, plan }, estimateUsd: plan.estimateUsd })`; returns `{ status:"pending_approval", approvalId, estimateUsd, capabilities, message: "Reply approve or deny..." }` and never calls DataForSEO.

- [ ] **Step 1: Write the failing test**

`test/chat-tools.test.ts` (memory stores + mocked retrieve/router deps):
- save profile tool calls merge with cleaned patch; empty strings/arrays ignored; existing product preserved when only audience sent.
- retrieval tool returns passages/citations from mocked retrieve; refusal `{ refused: true, reason: "no_evidence", passages: [] }` passes through; workspace id is the session workspace, not caller-supplied.
- SEO tool on `seo` lane: calls mocked `planSeoResearch`, creates one pending approval row with estimate, returns pending_approval, and `runDataForSeoCapability` is never invoked; missing site/market returns error/no approval.
- non-SEO lanes have no `seo_research` key in returned tools; all lanes have profile + retrieval tools.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/chat-tools.test.ts`
Expected: FAIL module not found.

- [ ] **Step 3: Implement tool factory** with injected deps; default tool call id from AI SDK options if present; wrap tool outputs/errors as plain objects; no network calls outside injection.

- [ ] **Step 4: Run test to verify it passes, then commit**

Run: `pnpm exec vitest run test/chat-tools.test.ts`
Expected: PASS.
Commit: `git add lib/chat/tools.ts test/chat-tools.test.ts && git commit -m "feat(chat): add profile, retrieval, and SEO approval tools"`

---

### Task 7: Durable text approval handler

**Files:**
- Create: `lib/chat/approval.ts`
- Test: `test/chat-approval.test.ts`

**Interfaces:**
- `parseApprovalReply(text: string): "approve" | "deny" | null` — trims, case-insensitive exact first word/phrase (`approve`, `deny`, optional punctuation).
- `handleApprovalReply(input: { workspaceId: string; text: string; deps?: { approvalStore?; assertBudget?; runCapability?; persistObservations?; recordUsage?; now? } }): Promise<{ handled: false } | { handled: true; status: "approved"|"denied"|"failed"; message: string; observations?: DataForSeoObservation[] }>`
- Flow: find pending approval; none or text not approve/deny → `{ handled:false }`; deny → decide deny, return handled with message `"Denied. No DataForSEO request was made."`; approve → decide approve, `assertBudget(workspaceId, approval.estimateUsd)` before any provider call, run each capability in saved plan sequentially, collect observations, persist observations, record usage, `markExecuted` with observations, return message; cap/execution failure marks failed (when approval approved) and returns handled failed with honest message; never executes twice.

- [ ] **Step 1: Write the failing test**

`test/chat-approval.test.ts` (memory approval store + injected spies):
- no pending → normal chat handled false; last message not approve/deny → handled false.
- deny: sets denied, no `runCapability`/budget/persist calls, message mentions no DataForSEO request.
- approve: budget check called with aggregate estimate **before** `runCapability`; capabilities execute in plan order; persist called with observations + workspace; usage recorded; approval status executed with result; second call returns handled false (idempotency).
- cap failure: approval marked failed, zero runCapability calls, message honest.
- provider failure: mark failed, message honest, no invented observations; workspace mismatch cannot resolve another workspace's pending approval.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/chat-approval.test.ts`
Expected: FAIL module not found.

- [ ] **Step 3: Implement deterministic reply parsing and approval flow** with injected deps; all execution calls server-side; never trust plan from client except persisted approval row.

- [ ] **Step 4: Run test to verify it passes, then commit**

Run: `pnpm exec vitest run test/chat-approval.test.ts`
Expected: PASS.
Commit: `git add lib/chat/approval.ts test/chat-approval.test.ts && git commit -m "feat(chat): add durable text approval flow for SEO research"`

---

### Task 8: Chat prompt, streaming service, and API route

**Files:**
- Create: `lib/chat/messages.ts`
- Create: `lib/chat/prompt.ts`
- Create: `lib/chat/service.ts`
- Create: `app/api/workspace/chat/route.ts`
- Test: `test/chat-prompt.test.ts`, `test/chat-route.test.ts`

**Interfaces:**
- `buildChatSystemPrompt({ lane, profile, hasPendingApproval? }): string` — includes `profilePromptBlock`, lane instructions, retrieval honesty rule, onboarding instruction when incomplete, and approval instruction when pending; SEO lane names `seo_research`; non-SEO lanes do not instruct calling `seo_research`.
- `extractUIMessageText(message: UIMessage): string` in `lib/chat/messages.ts` — joins `type === "text"` parts (used by service and client).
- `handleChatRequest(req: Request, deps?: { profileStore?; messageStore?; approvalStore?; retrieve?; routerDeps?; approvalDeps?; stream?: (args: { workspaceId; lane; system; messages; tools }) => Promise<Response> }): Promise<Response>`
- `POST /api/workspace/chat` delegates to `handleChatRequest`.
- Body schema: `{ workspaceId: z.uuid(), lane: z.enum(["gtm","seo","geo","content"]), messages: z.array(z.object({ id: z.string(), role: z.enum(["user","assistant","system"]), parts: z.array(z.unknown()) })) }`; 400 invalid; authorizeWorkspace 401/403; `dynamic = "force-dynamic"`.
- Default stream implementation uses `streamText({ model: neon(process.env.VANTAGE_CHAT_MODEL?.trim() || "deepseek-v4-1-flash-1017"), system, messages: await convertToModelMessages(messages), tools, stopWhen: stepCountIs(5) })` and returns `createUIMessageStreamResponse({ stream: toUIMessageStream({ stream: result.stream, tools }) })`; persists last user message before stream and assistant message on finish (via stream callback when available).

- [ ] **Step 1: Write the failing tests**

`test/chat-prompt.test.ts`: prompt includes profile values; null/incomplete profile includes onboarding text; pending approval includes `approve`/`deny` instruction; SEO prompt mentions `seo_research`, non-SEO does not.
`test/chat-route.test.ts`:
- invalid body (missing workspaceId, bad uuid, bad lane, bad messages) → 400 `{ error: "invalid_request" }`.
- other workspace id (`VANTAGE_BACKEND=memory` dev workspace) → 403 forbidden.
- normal chat: injected stream spy receives system containing saved profile, messages, tools including profile/retrieval; last user message appended to message store; returns injected Response.
- pending approval + user text `deny` → handler runs without calling stream spy; body message says denied; no runCapability.
- pending approval + `approve` → budget/run/persist invoked, stream called with approval observations context or response includes result; approval executed once.
- no pending approval + user text `approve` → normal stream call (no approval side effect).
- missing profile triggers onboarding instruction in system prompt.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm exec vitest run test/chat-prompt.test.ts test/chat-route.test.ts`
Expected: FAIL modules not found.

- [ ] **Step 3: Implement prompt builder, service, and route**; keep route thin, all errors map to 400/401/403/500 JSON except stream; no secret/content logging. Wire `createChatTools` and `handleApprovalReply`.

- [ ] **Step 4: Run tests to verify they pass, then commit**

Run: `pnpm exec vitest run test/chat-prompt.test.ts test/chat-route.test.ts`
Expected: PASS.
Commit: `git add lib/chat/messages.ts lib/chat/prompt.ts lib/chat/service.ts app/api/workspace/chat/route.ts test/chat-prompt.test.ts test/chat-route.test.ts && git commit -m "feat(chat): stream DeepSeek chat with onboarding, RAG, and approvals"`

---

### Task 9: Chat workspace UI and final verification

**Files:**
- Modify: `package.json`, `pnpm-lock.yaml` (add `@ai-sdk/react@4.0.206`)
- Create: `components/workspace-chat.tsx`
- Modify: `app/workspace/page.tsx`, `components/workspace-lane-page.tsx`
- Test: `test/workspace-chat-text.test.ts` (pure message text helper)

**Interfaces:**
- `WorkspaceChat({ workspaceId, lane }: { workspaceId: string; lane: ChatLane })` client component:
  - `useChat({ transport: new DefaultChatTransport({ api: "/api/workspace/chat", body: { workspaceId, lane } }) })` from `@ai-sdk/react`.
  - renders each message by role, joining text parts with `extractUIMessageText`; renders tool/pending status as plain text; textarea + send button; disabled while streaming; error line on failed send; no visual/generative components.
- `app/workspace/page.tsx`: keep auth/analytics, render `WorkspaceFrame active="gtm"` with `<WorkspaceChat workspaceId={workspaceId} lane="gtm" />`; remove old dashboard cards/imports from this page (keep old APIs/components untouched otherwise).
- `components/workspace-lane-page.tsx`: render `<WorkspaceChat workspaceId={workspaceId} lane={lane} />` instead of `LanePlaceholder`; keep auth/analytics/redirects.

- [ ] **Step 1: Write the failing test**

`test/workspace-chat-text.test.ts` imports `extractUIMessageText` from `@/lib/chat/messages` (created in Task 8) and asserts: multiple text parts joined in order; non-text parts ignored; empty parts → `""`; missing text → `""` (does not throw). Keep assertions on observable text only.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/workspace-chat-text.test.ts`
Expected: FAIL module not found.

- [ ] **Step 3: Implement UI, install `@ai-sdk/react@4.0.206`, update pages**

Run `pnpm add @ai-sdk/react@4.0.206` in the worktree. Build `WorkspaceChat` with plain Tailwind text layout consistent with existing pages; keep workspace/auth behavior. Update `app/workspace/page.tsx` and `components/workspace-lane-page.tsx`. Ensure no old card UI remains on chat pages.

- [ ] **Step 4: Verify and commit**

Run:
`pnpm exec vitest run test/chat-migration.test.ts test/chat-profile.test.ts test/chat-stores.test.ts test/dataforseo-router.test.ts test/dataforseo-client.test.ts test/dataforseo-usage.test.ts test/dataforseo-persist.test.ts test/chat-tools.test.ts test/chat-approval.test.ts test/chat-prompt.test.ts test/chat-route.test.ts test/workspace-chat-text.test.ts`
Expected: all PASS.
Run: `pnpm typecheck` (PASS), `pnpm build` (PASS).
Then local smoke: start `vite preview` with memory backend (as previously done for local preview), load `/workspace` and `/workspace/seo` in Playwright, confirm text chat renders and no console/hydration errors; do not use live DataForSEO.
Commit: `git add package.json pnpm-lock.yaml pnpm-workspace.yaml components/workspace-chat.tsx app/workspace/page.tsx components/workspace-lane-page.tsx test/workspace-chat-text.test.ts && git commit -m "feat(workspace): replace dashboard with streaming text chat"`

---

## Self-Review Notes

- Spec coverage: chat surface (T8/T9), onboarding/profile (T2/T6/T8), RAG tool (T6), SEO router/client/decision (T4/T5/T6), durable text approvals + cap (T3/T5/T7/T8), observations as evidence (T5), security/workspace scoping (T6/T7/T8), pending migration (T1), deferred corpus ingestion (explicit non-goal).
- Type consistency: `ChatLane`, `WorkspaceProfile`, `ProfileStore`, `StoredChatMessage`, `ChatApproval`, `SeoResearchRequest`, `SeoResearchPlan`, `DataForSeoObservation` are defined in Tasks 2–5 and referenced by name in later tasks.
- Review Focus tests are pinned in Tasks 2, 3, 5, 6, 7, 8 (empty patch merge, duplicate approval, cap fail-closed, no-approval `approve` text, refusal/workspace isolation).
- Live DeepSeek tool calling and Jev decision calls were verified on this branch during design; tests stay offline with injected fakes.
