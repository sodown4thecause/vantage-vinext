# Chat-first workspace with onboarding, SEO lane and RAG

**Status:** Approved (2026-12-17)
**Date:** 2026-12-17
**Deciders:** Liam + build agents

## Intent and why

ContextForDev's workspace is currently a card dashboard: a server-rendered
GTM page plus placeholder SEO/GEO/Content lanes. The product needs to become a
single text-first chat workspace. A new user is onboarded by the assistant,
which learns their product and keeps that profile in front of every model call.
From the same chat, the user can switch into a lane — starting with SEO — where
the model can reach live DataForSEO endpoints through a small controlled tool,
not by exposing ~100 raw endpoints. Answers must be grounded in current
SEO/GEO material (case studies and whitepapers will be uploaded later) rather
than stale model memory.

The first release is text only. Generative UI/visuals are deferred.

## Goals

- Replace the workspace landing with one streaming chat surface using AI SDK 7
  (`streamText`, `UIMessage`, `useChat`) and DeepSeek through the Neon AI
  Gateway (`deepseek-v4-1-flash-1017`).
- Onboard the user inside the chat: learn product, audience, competitors,
  communities/topics, and save the confirmed profile to `workspace_context`.
- Always include the saved profile in the system prompt so the model knows who
  it is serving, even when no document is retrieved.
- Make clicking **SEO** switch the chat into SEO mode with a controlled
  `seo_research` tool over reviewed DataForSEO live endpoints.
- Route DataForSEO requests through a tiered router: reviewed template match,
  then embedding shortlist, then a Jev/OpenJev decision model, then DeepSeek
  only for novel multi-endpoint work. Every billable call requires explicit
  user approval before execution.
- Reuse the existing `lib/rag` hybrid retrieval pipeline (chunking, pgvector +
  tsvector, RRF, rerank, refusal, citations) and expose it through the chat.
  The private corpus, upload UI, ingestion service, and freshness-aware ranking
  land later when case studies are uploaded.

## Non-goals

- No visual/generative UI components or charts in this release; plain text
  parts only.
- No Durable Object / Pi Durable agent migration in this release. The chat
  loop runs on the existing vinext Worker routes behind a capability seam so it
  can move into agents later without changing the UI or tool contracts.
- No autonomous posting, emailing, outreach, or community replies.
- No live DataForSEO, Firecrawl, crawl4ai, TinyFish, or AnyAPI calls in CI or
  without a user-approved budget path.
- No private case-study uploads, public-corpus scraping, ingestion service, or
  freshness ranking changes in v1. The existing evidence store and retrieval
  tool keep working; ingestion is a later slice when the user uploads material.
- No new model provider keys or provider SDKs: DeepSeek and Jev/OpenJev use
  the Neon AI Gateway; embeddings stay on the existing Workers AI binding.
- GEO and Content lanes are chat + profile + RAG only in v1; only SEO exposes
  live DataForSEO tools.

## Anti-goals

- Dumping ~100 DataForSEO endpoint tools into the model context.
- Letting the model guess SEO/GEO facts when retrieval refuses or data is
  stale.
- Letting a model-triggered tool spend money without a human approval step.
- Leaking one workspace's profile, messages, or evidence into another.
- Blocking the chat release on a full agent-durability rewrite.

## Constraints

- Repo rules: workspace scoping everywhere; paid calls behind a real approval
  gate; no production deployment, DNS change, or migration without Liam's
  explicit approval; treat model/document content as untrusted input; never
  expose secrets.
- Existing DB is Neon Postgres over the HTTP driver (`drizzle-orm/neon-http`,
  no interactive transactions). Pending migrations live in `drizzle/pending/`
  until approved; new chat persistence needs a reviewed migration.
- `lib/rag` currently uses Workers AI `bge-base-en-v1.5` (768 dimensions) and
  `@cf/baai/bge-reranker-base`; changing embedding dimensions/model requires a
  coordinated migration.
- AI SDK is `ai@7.1.10` + `@neon/ai-sdk-provider@1.9.2`; `@ai-sdk/react` will be
  added for `useChat`. AI SDK 7 UI messages are part-based (`UIMessage.parts`),
  and the preferred server helpers are `toUIMessageStream` +
  `createUIMessageStreamResponse` with `result.stream`.
- Neon AI Gateway decision models are `typesafeai-jev-1-14-0` and
  `openjev-qwen35-4b` (System One endpoint); Cloudflare Workers AI decision
  models are the same family and not a new dependency.
- The official DataForSEO v3 MCP server
  (`dataforseo/mcp-server-typescript`, `dataforseo-mcp-server`) is a four-tool
  docs + `api_request` bridge (`docs_index`, `docs_list_sections`,
  `docs_search`, `api_request`), not a hundred-tool endpoint server.
  `DATAFORSEO_USERNAME` / `DATAFORSEO_PASSWORD` are present in the environment.
  The Worker runtime calls the same live REST endpoints directly over HTTPS
  with Basic auth and the `api_request` JSON-array body contract (standard
  `/v3/...` paths); the MCP server/CLI is used in development to verify each
  endpoint's request/response schema from its docs before coding an adapter.
  No stdio MCP child process is spawned inside the Worker.
- Auth is enforced by `authorizeWorkspace()`; workspace id always comes from
  the session, never from the client.

## Approaches considered

1. **AI SDK chat on current Worker routes (chosen).** New streaming chat route
   and client, Neon-backed chat messages, profile injection, lane-specific
   system prompts/tools, DataForSEO router with decision model, existing RAG
   reused. Fast, matches text-first goal, no new Cloudflare resources. Loses
   durable/resumable agent sessions for now; a typed capability seam keeps that
   migration open.
2. **Full ADR agent stack now.** Durable Object orchestrator and lane agents
   with Pi Durable sessions, DO SQLite, approvals, Code Mode. Durable by
   design, but requires new bindings/migrations/approvals before a chat box
   exists and is too heavy for this step.
3. **Minimal chat shell only.** Onboarding + streaming + profile memory, no
   lane tooling/RAG. Smallest, but clicking SEO has no live DataForSEO access,
   missing the main ask.

Approach 1 is selected. Ship in slices: (a) chat shell + onboarding + profile
injection + existing RAG tool, (b) SEO lane + DataForSEO router/decision model
+ approvals, (c) later, when the user uploads case studies: upload/ingestion and
freshness ranking.

## Design

### Chat surface and lanes

- `/workspace` renders the chat workspace for the `gtm` lane;
  `/workspace/seo`, `/workspace/geo`, `/workspace/content` render the same
  component with their lane mode. Sidebar keeps the existing lane nav
  (`lib/workspace/lanes.ts`); no dashboard cards on the chat page.
- Client component uses `useChat` from `@ai-sdk/react` with
  `DefaultChatTransport` posting to `POST /api/workspace/chat`. It renders only
  text parts and plain-text status/approval lines; input is a textarea with
  send button.
- `POST /api/workspace/chat` validates the body with zod, calls
  `authorizeWorkspace()`, loads the workspace profile and recent messages, and
  streams with `streamText`:
  - `model: neon(process.env.VANTAGE_CHAT_MODEL ?? "deepseek-v4-1-flash-1017")`
  - `messages: await convertToModelMessages(...)`
  - `tools` for the active lane, `stopWhen: stepCountIs(5)`
  - response via `toUIMessageStream` + `createUIMessageStreamResponse`.
- Persist UIMessage parts to a new workspace-scoped table (expected
  `workspace_messages`: `id`, `workspace_id`, `lane`, `role`, `parts jsonb`,
  `created_at`, indexed by `(workspace_id, created_at)`) through a reviewed
  pending migration. One continuous thread per workspace; lane is stored with
  each message. Existing workspace APIs remain intact.

### Onboarding and profile memory

- Canonical profile maps onto the existing `workspace_context` shape so
  existing readers (`get_workspace_context`, watchlist) keep working:
  - `product` = product description (existing)
  - `audience` = target customer (existing)
  - `competitors[]` = competitors (existing)
  - `topics[]` = keywords (existing)
  - new nullable columns in the same pending migration: `website`, `communities[]`,
    `market`
- Onboarding is complete when `product` and `audience` are non-empty; website,
  competitors, communities, and keywords are asked as enrichment, one focused
  question at a time, and confirmed back to the user.
- If `workspace_context` is missing/incomplete, the system prompt instructs the
  assistant to onboard. A server-side `save_workspace_profile` tool (zod schema,
  workspace from session) **merges** non-empty fields into `workspace_context`;
  omitted/undefined fields never clear existing values.
- Every chat request reads `workspace_context` and injects a fixed
  "Workspace profile" block into the system prompt (product, audience,
  competitors, communities, topics, website, market, updated-at), independent
  of retrieval. Missing profile is stated explicitly so the model never invents
  it.
- `seo_research` defaults `site` from `workspace_context.website` and `market`
  from `workspace_context.market` (falling back to an explicit tool argument;
  if neither exists, the tool asks for them). v1 onboarding is conversational
  only; scraping the product URL with Firecrawl/crawl4ai is a later enhancement.

### RAG and freshness

- Reuse `lib/rag/chunk.ts`, `lib/rag/embed.ts`, `lib/rag/retrieve.ts`
  unchanged. Retrieval stays workspace-scoped, hybrid lexical+vector, RRF,
  reranked, with the existing refusal threshold and citation fields.
- Add a `retrieve_workspace_knowledge` tool the chat model can call for
  SEO/GEO questions; it returns cited passages or an explicit refusal
  (`no_evidence` / `low_confidence`). The system prompt requires the model to
  say when it lacks current evidence rather than answering from memory.
- The private corpus, upload UI/route, ingestion service, and freshness-aware
  ranking are deferred to slice (c) once case studies are uploaded. The
  existing `evidence` table already carries `published_at`, `retrieved_at`, and
  `expires_at`, so ingestion and freshness ranking can be added without changing
  the retrieval contract or chat tool schema.

### SEO lane and DataForSEO router

- Keep the model-facing surface tiny: one `seo_research` tool with
  `{ question, site?, market?, capability? }`, not one tool per endpoint.
- Server-side adapter calls live DataForSEO REST endpoints using
  `DATAFORSEO_USERNAME` / `DATAFORSEO_PASSWORD` (Basic auth, server-only; never
  logged or sent to the client). Responses are bounded and shaped into
  observations with `summary`, `sourceUrl`, `observedAt`, and cost.
- Router follows the ADR tiers, cheapest first:
  1. Exact template match in the maintained SEO capability table (initial:
     `keyword_gap`, `keyword_volume`, `serp_snapshot`, `backlink_profile`,
     `referring_domain_pull`; exact paths in `docs/adr/agentic-workspace.md`).
  2. Embedding similarity over endpoint/capability descriptions for a shortlist.
  3. Jev/OpenJev decision model (`neon.decisionModel`, default
     `typesafeai-jev-1-14-0`, alternate `openjev-qwen35-4b`) picks from the
     shortlist using typed choice questions; no free-text generation.
  4. DeepSeek plans a novel multi-endpoint route only when tiers 1–3 cannot.
- GEO templates (`llm_mention_scan`, `chatgpt_answer_scrape`,
  `perplexity_answer`, `google_ai_overview`) are reserved for the GEO release;
  in v1 `/workspace/geo` is chat + profile + RAG only and registers no live
  DataForSEO tool.
- Approvals use AI SDK 7 signed tool approval with a text-only UI and durable
  rows in v1:
  - The model cannot self-approve. The chat `streamText` call configures
    `toolApproval` so `seo_research` requires `user-approval` (non-billable
    tools stay `not-applicable`) and sets `experimental_toolApprovalSecret`
    from a server-only resolver (`TOOL_APPROVAL_SECRET`, falling back to
    `BETTER_AUTH_SECRET`/`AUTH_SECRET`; production fails closed without a
    strong secret, while explicit local memory/tests use a deterministic
    fallback). The secret is never logged or exposed.
  - Before approval, the approval policy estimates the **whole route**
    (aggregate estimate), records a pending approval row in a workspace-scoped
    table (`workspace_chat_approvals`: id, workspace_id, message_id,
    tool_call_id, input jsonb, estimate_usd, status, created_at, decided_at,
    result jsonb) for plan/estimate/audit, and returns a plain-text reason with
    route, endpoints, and estimated cost.
  - The chat renders the approval reason as plain text. When the conversation
    has an unanswered manual `approval-requested` part (searched across all
    messages newest first, so intervening normal chat does not orphan it),
    typing `approve` or `deny` calls `addToolApprovalResponse` (auto-sending
    via `lastAssistantMessageIsCompleteWithApprovalResponses` plus an
    outstanding-response fallback) instead of sending normal chat text;
    without a pending approval request the same words remain ordinary chat.
  - On replay the AI SDK verifies the HMAC signature and revalidates the input
    and approval policy. Only then does `seo_research` claim the pending row
    and run per-capability budget checks, DataForSEO calls, evidence
    persistence, and usage recording. Denial marks the pending row denied and
    makes zero provider calls; duplicate approval replays cannot execute twice.
    The tool claims its row by tool call id; a denial clears it, and a new
    normal chat turn supersedes an unanswered approval, so a stale pending row
    never blocks later requests.
  - Tool identity comes from the session via `authorizeWorkspace()` and is
    passed through each tool's zod `contextSchema` / `toolsContext`
    (`{ workspaceId, userId }`); tool input schemas never accept workspace or
    user ids.
  - No approval-console integration in v1; existing approvals routes stay as-is.
  - Approved spend guard: interactive per-route approval plus a hard
    per-workspace/provider daily cap from `VANTAGE_DATAFORSEO_DAILY_CAP_USD`
    (must be a positive number; unset, zero, or invalid fails closed), checked
    against `usage_events` before every billable request.
- Observations are persisted into the workspace's existing `evidence` store
  (source `dataforseo:<capability>`, deterministic external id/content hash,
  `url` = source URL, `retrieved_at` = observedAt, bounded expiry) and chunked
  through `lib/rag`, so later retrieval can cite them without a separate cache
  table.

### Models and configuration

- Chat/drafting: DeepSeek `deepseek-v4-1-flash-1017` through
  `@neon/ai-sdk-provider` (`NEON_AI_GATEWAY_BASE_URL`,
  `NEON_AI_GATEWAY_TOKEN`).
- Tool calling through the Neon AI Gateway was verified on this production
  branch with a live `streamText` + `tool` + `stopWhen: stepCountIs(3)` smoke:
  DeepSeek made a tool call (2 steps) and answered from the tool result. Keep
  DeepSeek as the chat model; no fallback model switch in v1.
- Routing/classification: Jev/OpenJev decision models through the same gateway
  (`neon.decisionModel`), used only for bounded choices/scores.
- Embeddings/rerank: existing Workers AI binding/model ids; no new provider.
- Config env: `VANTAGE_CHAT_MODEL` optional override; DataForSEO credentials
  server-side only. New deployment env requirements are listed for approval;
  no production changes in this work.

### Security and failure handling

- Every route and tool uses the session's workspace; client-supplied workspace
  ids must match or are rejected.
- Profile, messages, retrieved passages, and provider output are untrusted
  data in prompts; evidence passages are labelled as data.
- Never log message content, tokens, API credentials, or raw provider bodies;
  log hashes/latency/status like retrieval logs.
- Partial failures degrade explicitly: missing profile → onboarding; refused
  retrieval → honest no-evidence answer; DataForSEO error/timeout → tool error
  shown as text, no invented figures.
- Tool input/output validation at every trust boundary with zod; bounded
  response sizes.

### Verification

- TDD first for: onboarding/profile merge and prompt injection; chat route
  auth/validation and streaming response shape; message persistence and
  workspace scoping; signed tool approval flow (HMAC replay verification,
  context schema scoping, and no-provider-call-on-deny/duplicate); DataForSEO
  router tier selection with mocked
  decision model; RAG retrieval citations/refusal through the new tool.
- Unit/route tests run offline with mocked providers; live DeepSeek smoke stays
  a separate opt-in script (existing `gateway:smoke` pattern; tool-calling
  smoke verified). No live paid DataForSEO calls in CI.
- `pnpm typecheck`, focused vitest suites, and Playwright text-chat smoke
  (mocked/fixture model) before completion. Browser verification of the local
  preview with the in-memory backend where practical.

## What is left to the builder

- Exact prompt wording, minimal styling of the chat layout, and message table
  column/index details; implement via a reviewed pending migration.
- Exact DataForSEO request schema/price verification during implementation
  (verify against live docs; keep the SEO capability table reviewed and tested).
- Later upload UI/ingestion and freshness ranking once case studies arrive; the
  existing evidence/retrieval contract stays stable.
- Any later move of the chat loop into Durable Objects: keep the tool
  interface and route contract stable.

## Rollout order (blocking)

- `drizzle/pending/0008_chat.sql` must be explicitly approved and applied to
  the target database **before** this branch is merged or deployed. With
  `DATABASE_URL` configured, every chat request reads the new
  `workspace_context` columns (`website`, `communities`, `market`) and the
  workspace page/chat read and write `workspace_messages` and
  `workspace_chat_approvals`; without the migration `/workspace` chat returns
  HTTP 500. Applying it (moving the SQL and adding the journal entry) is a
  separate approved step; do not apply it automatically.

## Open items

- Case studies/whitepapers will be uploaded by the user later; v1 ships without
  a private corpus and must work honestly with no evidence.
- Deployment of new env vars and the pending chat/approval migration require
  Liam's explicit approval.
- DataForSEO live calls stay disabled unless `VANTAGE_DATAFORSEO_DAILY_CAP_USD`
  is set to a positive amount and per-route approval is granted.
