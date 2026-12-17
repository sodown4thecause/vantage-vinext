# Chat-first workspace with onboarding, SEO lane and RAG

**Status:** Proposed (pending design approval)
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
  tsvector, RRF, rerank, refusal, citations) and prepare it for SEO/GEO
  document ingestion with freshness metadata. Upload UI and the private corpus
  are deferred; the ingestion path arrives with the corpus.

## Non-goals

- No visual/generative UI components or charts in this release; plain text
  parts only.
- No Durable Object / Pi Durable agent migration in this release. The chat
  loop runs on the existing vinext Worker routes behind a capability seam so it
  can move into agents later without changing the UI or tool contracts.
- No autonomous posting, emailing, outreach, or community replies.
- No live DataForSEO, Firecrawl, crawl4ai, TinyFish, or Monid calls in CI or
  without a user-approved budget path.
- No private case-study uploads or public-corpus scraping yet; document
  ingestion is a later slice.
- No new model provider keys or provider SDKs: DeepSeek and Jev/OpenJev use
  the Neon AI Gateway; embeddings stay on the existing Workers AI binding.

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
- The DataForSEO MCP server is not configured in this Worker/runtime today;
  `DATAFORSEO_USERNAME` / `DATAFORSEO_PASSWORD` are present in the environment.
  The live REST endpoints are the runtime path; the MCP server may be used in
  development for endpoint discovery/catalogue work.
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
injection, (b) SEO lane + DataForSEO router/decision model + approvals,
(c) document upload/ingestion and freshness-aware RAG.

## Design

### Chat surface and lanes

- `/workspace` renders the chat workspace for the `gtm` lane;
  `/workspace/seo`, `/workspace/geo`, `/workspace/content` render the same
  component with their lane mode. Sidebar keeps the existing lane nav
  (`lib/workspace/lanes.ts`); no dashboard cards on the chat page.
- Client component uses `useChat` from `@ai-sdk/react` with
  `DefaultChatTransport` posting to `POST /api/workspace/chat`. It renders only
  text parts (and a plain-text fallback for tool status/pending approval);
  input is a textarea with send button.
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

- If `workspace_context` is missing/incomplete, the system prompt instructs the
  assistant to onboard: ask about product URL/description, target customer,
  competitors, communities, and keywords, one focused question at a time, and
  confirm what it heard.
- A server-side `save_workspace_profile` tool (zod schema, workspace from
  session) upserts `workspace_context` once the user confirms. It is the only
  writer of the profile.
- Every chat request reads `workspace_context` and injects a fixed
  "Workspace profile" block into the system prompt (product, audience,
  competitors, topics, updated-at), independent of retrieval. Missing profile
  is stated explicitly so the model never invents it.
- v1 onboarding is conversational only; scraping the product URL with
  Firecrawl/crawl4ai is a later enhancement.

### RAG and freshness

- Reuse `lib/rag/chunk.ts`, `lib/rag/embed.ts`, `lib/rag/retrieve.ts`
  unchanged where possible. Retrieval stays workspace-scoped, hybrid
  lexical+vector, RRF, reranked, with the existing refusal threshold and
  citation fields.
- Add a `retrieve_workspace_knowledge` tool the chat model can call for
  SEO/GEO questions; it returns cited passages or an explicit refusal
  (`no_evidence` / `low_confidence`). The system prompt requires the model to
  say when it lacks current evidence rather than answering from memory.
- Document ingestion (later slice, when case studies are uploaded or a public
  corpus is seeded) writes `evidence` + `evidence_chunks` with `published_at`,
  `retrieved_at`, and source metadata. Freshness-aware ranking prefers recent
  published/retrieved material for SEO/GEO queries while still surfacing
  relevant older references with dates visible.
- Upload UI/route is deferred until the user provides case studies; the
  ingestion service and tests are designed now so adding it is additive.

### SEO lane and DataForSEO router

- Keep the model-facing surface tiny: one `seo_research` tool with
  `{ question, site, market, capability? }`, not one tool per endpoint.
- Server-side adapter calls live DataForSEO REST endpoints using
  `DATAFORSEO_USERNAME` / `DATAFORSEO_PASSWORD` (Basic auth, server-only; never
  logged or sent to the client). Responses are bounded and shaped into
  observations with `summary`, `sourceUrl`, `observedAt`, and cost.
- Router follows the ADR tiers, cheapest first:
  1. Exact template match in the maintained capability table (initial:
     `keyword_gap`, `keyword_volume`, `serp_snapshot`, `backlink_profile`,
     `referring_domain_pull`, `llm_mention_scan`, `chatgpt_answer_scrape`,
     `perplexity_answer`, `google_ai_overview`; exact paths in
     `docs/adr/agentic-workspace.md`).
  2. Embedding similarity over endpoint/capability descriptions for a shortlist.
  3. Jev/OpenJev decision model (`neon.decisionModel`, default
     `typesafeai-jev-1-14-0`, fallback/alternate `openjev-qwen35-4b`) picks from
     the shortlist using typed choice questions; no free-text generation.
  4. DeepSeek plans a novel multi-endpoint route only when tiers 1–3 cannot.
- Every billable call is estimated and requires explicit user approval before
  execution. The `seo_research` tool exposes an approval step (AI SDK tool
  approval / server-side gate re-check); the model cannot self-approve. A
  denied or interrupted approval makes no network request. Cache/catalogue
  reads and authorized non-billable reads remain ungated.
- Existing `lib/workflows/research-plan.ts` capability/connector contract is
  reused or extended; `lib/providers/paid-call.ts` gates execution.

### Models and configuration

- Chat/drafting: DeepSeek `deepseek-v4-1-flash-1017` through
  `@neon/ai-sdk-provider` (`NEON_AI_GATEWAY_BASE_URL`,
  `NEON_AI_GATEWAY_TOKEN`).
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

- TDD first for: onboarding/profile upsert and prompt injection; chat route
  auth/validation and streaming response shape; message persistence and
  workspace scoping; DataForSEO router tier selection with mocked decision
  model; paid-call approval prevents execution until approved; RAG retrieval
  citations/refusal and freshness ranking.
- Unit/route tests run offline with mocked providers; live DeepSeek smoke stays
  a separate opt-in script (existing `gateway:smoke` pattern). No live paid
  DataForSEO calls in CI.
- `pnpm typecheck`, focused vitest suites, and Playwright text-chat smoke
  (mocked/fixture model) before completion. Browser verification of the local
  preview with the in-memory backend where practical.

## What is left to the builder

- Exact prompt wording, minimal styling of the chat layout, and message table
  column/index details; implement via a reviewed pending migration.
- Whether tool approval uses AI SDK's `toolApproval`/`needsApproval` primitives
  directly or a thin server-owned approval record; must keep server-side
  re-check and no-spend-on-deny guarantees.
- Exact DataForSEO request schema/price verification during implementation
  (verify against live docs; keep capability table reviewed and tested).
- How the future upload UI/ingestion is exposed once case studies arrive; the
  ingestion service seam and freshness fields are in scope, the private corpus
  is not.
- Any later move of the chat loop into Durable Objects: keep the tool
  interface and route contract stable.

## Open items

- Case studies/whitepapers will be uploaded by the user later; v1 ships without
  a private corpus and must work honestly with no evidence.
- Deployment of new env vars and the pending chat migration require Liam's
  explicit approval.
