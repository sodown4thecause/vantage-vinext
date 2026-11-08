# ADR: Agentic workspace and agent registry

**Status:** Proposed  
**Date:** 2026-11-07  
**Deciders:** Liam + build agents

## Context

Vantage is a workspace of durable agents, not pages with incidental AI calls. The four tabs—GTM, SEO, GEO, and Content—are consoles over named agents sharing chat, evidence, budgets, and approval semantics. This ADR fixes ownership and runtime boundaries; it does not create resources or implement agents.

## 1. Agent roster

Every product feature has a named Agent class backed by a Durable Object. Current Pi documentation implements this as `DurableObject` + `Lifecycle` + `PiHarness`, rather than requiring the older `Agent` base class. Pi owns `pi_` transcript/task tables. Every class also stores `{ workspaceId, runs: { operationId, status, milestones }[], approvals[], spend }`; additional state sketches follow.

| Tab | Owning Agent class | State sketch | Schedule and tools | Resumable-run need | Durably approved ship-step |
|---|---|---|---|---|---|
| Shared | `WorkspaceOrchestratorAgent` | Root conversation, child runs, active tab, approvals | On message; feature-agent and KB tools | Resume root and reattach children | No independent ship-step; child policy applies |
| GTM / chat | `UrlOnboardingAgent` | URL, product profile, competitors, proposed sources, exactly three suggestions | On URL/profile change; crawl/read, KB, suggestion generation | Checkpoint profile → competitors → sources → suggestions | Metered crawling; no publication |
| GTM | `GtmCollectorAgent` | Query basket, source cursors, daily cap/reservations/spend, seen threads | Hourly cron; Firecrawl, Scavio X, fallback source adapters | Detached per-source scans; cursor and dedupe checkpoints | Metered provider fallback before invocation |
| GTM | `FiveSignalScorerAgent` | Thread evidence, fit/intent/evidence/momentum/timing, draftability, rationale, scorer version | On collected batch; scoring and KB-evidence tools | Idempotent thread/scorer-version batches | External paid enrichment, if ever added |
| GTM | `MorningDigestAgent` | Digest window/spec, expert-first drafts, KB citations, delivery state; ranked threads read from scorer RPC | Per-customer morning cron; scorer reads, KB search, grounded drafting | Restart per thread/draft without duplicate digest | External delivery via `NotificationsAgent`; never community posting |
| SEO | `SeoResearchAgent` | GSC properties, questions, cached evidence, selected routes, estimates | On demand/scheduled report; DataForSEO router, keywords/SERP/backlinks, GSC | Detached multi-endpoint routes and task polling | Every billable DataForSEO call with estimate |
| GEO | `ChatGptGeoAgent`, `PerplexityGeoAgent`, `AiOverviewsGeoAgent` | Engine, query set, answers, citations/competitors, observed-at, evidence lineage | On demand/scheduled visibility pass; engine-specific router templates | Detached prompts/tasks; resume polling and citation extraction | Every billable DataForSEO call with estimate |
| Content | `BlogDraftAgent` | Brief, evidence/citations, MDX draft, humanizer report, versions | On demand; GTM/SEO/GEO evidence, KB, MDX, blader/humanizer | Checkpoint research → draft → rewrite → MDX | Publishing/export to an external system; Liam posts |
| Content | `SocialDraftAgent` | Channel, brief, grounded drafts, citations, versions | On demand; KB/evidence and drafting/humanizer tools | Resume per channel/version | Every external send/publish |
| Content | `OutreachAgent` | Prospect/context, draft, approval status; no autonomous-send cursor | On demand only; KB/context and draft tools | Resume drafting and approval wait | Every send; community replies remain human-posted |
| Shared | `KnowledgeBaseAgent` | Source documents, chunks, citations, index version, ingestion runs | On ingest/reindex; MDX/docs ingestion and grounded search | Checkpoint source ingestion/indexing | Metered source ingestion |
| Shared | `NotificationsAgent` | Preferences, in-app inbox, deliveries, idempotency keys | On event plus retry alarm; inbox and approved email/push adapters | Resume fan-out per delivery without duplicates | Every external email/push send; in-app inbox writes are ungated |

Additional invariants:

- Draft replies are expert-first, never promotional: answer the actual question with KB-grounded citations; no promotion/link drops, and a link only when explicitly requested. Scoring favors draftability over link insertion. The blader/humanizer is a meaning-preserving rubric inside content drafting, never detector evasion or community-reply rewriting.
- `contextfor.dev` is client zero, with no budget/approval exception. Its first campaign uses the GTM agents; Slice 5's client-zero MDX story uses `BlogDraftAgent`. Onboarding/chat always supplies three personalized plain-outcome starters, never bare GTM/SEO/GEO acronyms.

## 2. Agent engine: Pi Durable

- Use `PiHarness` with Agents SDK **>=0.33** and Pi **1.5**. One conversation has one DO and uses its root session (`"1"`). Pi SQLite holds transcripts/inbox/tasks; application tables hold the roster state above.
- Submit long work with durable `submit()` and a retry-stable idempotent `operationId`; await with `wait()`. Lifecycle alarms wake sleeping/interrupted work; crash, eviction, or deployment resumes from the last checkpoint. Stream `session.watch()` over WebSocket and apply deltas with `@earendil-works/chord`.
- Pin one exact `agents` release to its single supported Pi minor and lock all Pi packages together. **Roll forward only:** never deploy a Worker using an older Pi minor against newer conversations. AI SDK `createAI` remains a fallback, not a second orchestration model.
- Pi Durable has **no approval step**. Read-only/idempotent tools may be `replay: "safe"`; spend/send/publish tools are `replay: "unsafe"` and cannot perform their side effect until Cloudflare durable approval succeeds. Use durable Code Mode `requiresApproval` for connector calls and Workflow `waitForApproval()` for other long ship-steps; persist actor, arguments, estimate, decision, and idempotency key.

Sources: [Pi harness](https://developers.cloudflare.com/agents/harnesses/pi/), [Pi extensions/recovery](https://developers.cloudflare.com/agents/harnesses/pi/extensions/), [approval patterns](https://developers.cloudflare.com/agents/concepts/agentic-patterns/human-in-the-loop/).

## 3. Orchestrator pattern

One foreground `WorkspaceOrchestratorAgent` owns each root conversation. Feature agents appear as callable Pi tools (agents-as-tools), with child `session.watch()` timelines streamed into the parent console. Long scans detach immediately, return a `runId`, and report live progress plus durable milestones; completion handlers are idempotent.

Cloudflare's retained `agentTool()`/`runAgentTool()` helpers currently document Think/`AIChatAgent`, not `PiHarness`. A Pi-to-feature-DO adapter, timeline forwarding, and detached milestone bridge are **verify at implementation** against [Agents as tools](https://developers.cloudflare.com/agents/agent-class/agent-tools/). Until that spike passes, use explicit typed DO RPC and our run registry; do not claim `agentTool()` supports Pi.

**Issue #20 implementation clarification.** Queue ingress terminates at a Worker
`queue()` handler, which authenticates and workspace-scopes messages before a
typed collector-DO RPC; a Durable Object is not a direct queue consumer. The
collector owns raw/scored source checkpoints and durable cursors, while the
scorer owns ranked rows and the digest reads them by RPC. Approval records are
operation-scoped single-use attempts: an ambiguous thrown call requires a new
explicit approval, never an automatic second spend. Digest drafts default to
no link unless the thread explicitly requested one. These boundaries refine
the ADR without creating or wiring Cloudflare resources.

## 4. Channels and agent-friendly construction

| Channel | Decision |
|---|---|
| Tab console | Render live agent state/runs, not page-local jobs. Standardize on `useAgent`/`useAgentChat`; the Pi WebSocket/`session.watch()` transport adapter is **verify at implementation**. |
| Webhooks | Authenticate, scope to a workspace, and use the inbound event ID as `operationId`; webhooks invoke the same commands as chat. |
| MCP / WebMCP | Expose the same scoped commands, timelines, and approvals to Liam's fleet and phone; no channel bypasses policy. |
| Registration | Host `/auth.md` and OAuth protected-resource metadata using WorkOS's open protocol. Meter agent-verified signups from day one. Non-preview registration/OAuth changes touching Neon Auth are a Liam checkpoint. |
| Skills | Publish `npx skills add <ref>` installable skills for all four tabs, evidence conventions, and approval semantics. |
| CLI | Deferred until auth.md, skills, and MCP/WebMCP prove the same surface. |

**Parity rule:** every human action in a tab UI has an agent-reachable equivalent through chat, webhook, MCP/WebMCP, or a skill-invoked command. Auth.md discovery/registration is part of Slice 9, not enabled here. Sources: [client SDK](https://developers.cloudflare.com/agents/agent-class/communication-channels/chat/client-sdk/), [WorkOS auth.md](https://workos.com/blog/agent-registration-with-auth-md), [protocol](https://github.com/workos/auth.md).

## 5. Model boundary

Default to `createAI` from `agents/models/pi-ai`, using Workers AI or AI Gateway on the paid Workers plan. Use Liam's existing AI workers gateway only where its route is needed; the router's small decision model also uses Workers AI. AI SDK fallback uses the separate `agents/models/ai-sdk` entry point. No direct provider SDKs, new keys, gateway, binding, or model-provider wiring change without a Liam checkpoint. See [Pi AI provider](https://developers.cloudflare.com/agents/models/pi-ai/).

## 6. DataForSEO code-mode router

Expose DataForSEO MCP operations as nested tools to Pi code mode (`createCodemodeExtension` with `RemoteCodemodeSandbox`), not as ~100 model-facing tools. The executor runs selected endpoints in the isolated sandbox, filters/shapes results, and returns only evidence needed by the agent. The Pi-to-Cloudflare durable Code Mode approval bridge and executor schema types are **verify at implementation**; paid execution stays disabled until proven. Sources: [Pi code mode](https://github.com/earendil-works/pi/tree/main/packages/durable#code-mode), [Cloudflare durable runtime](https://developers.cloudflare.com/agents/tools/codemode/durable-runtime/).

| Tier | Route, cheapest first | Model cost |
|---|---|---|
| 1 | Normalized task matches the maintained template table; execute its exact endpoint list | None |
| 2 | Novel phrasing: embedding similarity over catalog schemas returns a shortlist | Embedding only |
| 3 | Small Workers AI decision model selects only from that shortlist | Small model |
| 4 | Full agent model plans a multi-endpoint route | Full model |

Canonical template registry (initial version; endpoint paths verified against [DataForSEO docs](https://docs.dataforseo.com/v3/)):

| Template | Exact endpoint path(s) |
|---|---|
| `keyword_gap` | `/v3/dataforseo_labs/google/domain_intersection/live` |
| `keyword_volume` | `/v3/keywords_data/google_ads/search_volume/live` |
| `serp_snapshot` | `/v3/serp/google/organic/live/advanced` |
| `backlink_profile` | `/v3/backlinks/backlinks/live` |
| `referring_domain_pull` | `/v3/backlinks/referring_domains/live` |
| `llm_mention_scan` | `/v3/ai_optimization/llm_mentions/search_mentions/live` |
| `chatgpt_answer_scrape` | `/v3/ai_optimization/chat_gpt/llm_scraper/live/advanced` |
| `perplexity_answer` | `/v3/ai_optimization/perplexity/llm_responses/live` |
| `google_ai_overview` | `/v3/serp/google/organic/live/advanced` with `load_async_ai_overview: true` |

All DataForSEO routes above are treated as billable: estimate request count, depth, and option multipliers, then durably approve before execution. Cached/catalog reads and authorized Google Search Console reads are ungated. Request schemas, Standard-versus-Live selection, and current prices are **verify at implementation**. Log every cache miss and chosen tier; review misses each release and promote repeated tasks into this table with tests.

## 7. Porting and review rule

Every feature PR in Slices 2–7 names its owning Agent class and registry key in its description. A product route/page/job without an owner does not merge. Slice 5 maps to `BlogDraftAgent`; Slice 7's scan/research prototype maps to `GtmCollectorAgent` with `FiveSignalScorerAgent` handoff. Infrastructure-only PRs may be explicitly N/A, but cannot use that exemption for product behavior.

Required review checklist:

- [ ] Owning Agent class/registry key named; UI-to-agent parity mapping included.
- [ ] State, schedule, idempotent resume, and approval behavior covered by tests or a documented implementation plan.
- [ ] New packages, bindings, migrations, and provider/Neon changes listed for Liam; none applied implicitly.

## 8. Registry and configuration skeleton

This is the pattern for a later `src/agents/registry.ts`, not a file created by this slice. Add every class from Section 1; class-valued entries preserve typed stubs while keys supply stable DO class names.

```ts
import type { DurableObject } from "cloudflare:workers";
import { WorkspaceOrchestratorAgent } from "./workspace-orchestrator";
import { GtmCollectorAgent } from "./gtm-collector";

export type AgentClass = new (
  ctx: DurableObjectState,
  env: Env,
) => DurableObject;
export type AgentTab = "Shared" | "GTM" | "SEO" | "GEO" | "Content";
type Registration = { agentClass: AgentClass; binding: string; tab: AgentTab };

export const agentPackages = [
  "agents", "@earendil-works/pi-durable", "@earendil-works/pi-ai",
  "@earendil-works/pi-schema", "@earendil-works/chord", "@cloudflare/codemode",
] as const;

export const registry = {
  WorkspaceOrchestratorAgent: {
    agentClass: WorkspaceOrchestratorAgent, binding: "WORKSPACE_ORCHESTRATOR", tab: "Shared",
  },
  GtmCollectorAgent: {
    agentClass: GtmCollectorAgent, binding: "GTM_COLLECTOR", tab: "GTM",
  },
  // Remaining Section 1 classes register here as their slices land.
} as const satisfies Record<string, Registration>;

export type AgentClassName = keyof typeof registry;
export const durableObjectBindings = Object.entries(registry).map(
  ([class_name, entry]) => ({ name: entry.binding, class_name }),
);
export const sqliteClassNames = Object.keys(registry) as AgentClassName[];
```

After checkpoint, merge this Wrangler-shaped fragment into vinext's `cloudflare.config.ts` using its actual config helper:

```ts
{
  ai: { binding: "AI" },
  worker_loaders: [{ binding: "LOADER" }],
  durable_objects: { bindings: durableObjectBindings },
  migrations: [{ tag: "v1", new_sqlite_classes: sqliteClassNames }],
}
```

Each DO class gets its own binding and SQLite migration; append new migration tags, never rewrite old ones. Lock the selected `agents` release and compatible Pi packages together. **No `src`, package, or Cloudflare config change lands now.** Liam's implementation checkpoint must list all roster DO bindings/migrations, `AI`, `LOADER`, approval Workflow bindings, and any later Neon Auth setting; this slice creates none.

## 9. Generative UI

Use [`vercel-labs/json-render`](https://github.com/vercel-labs/json-render) for Generative UI. Agent answers in every tab stream text plus a json-render spec, rendered progressively with SpecStream rather than remaining text-only. Each lane catalog is the guardrail: agents receive `catalog.prompt()` (component definitions and props schemas) in their system prompts and emit only catalog components. When no component fits, degrade gracefully to plain text instead of inventing one.

| Lane | Initial catalog families |
|---|---|
| GTM | `ThreadCard` for conversations |
| SEO | `KeywordTable`, `BacklinkTable` |
| GEO | `VisibilityGraph`, `Metric` for ChatGPT/Perplexity/AI Overviews citation views |
| Content | `DigestCard`, post cards, artifact cards |
| Shared | `ApprovalCard` for inline durable-approval prompts with cost estimate and approve/deny |

`ApprovalCard` is the visible half of approval, not the authority: its actions invoke the same durable runtime in our code, and rendering a card never authorizes a side effect. The web console uses `@json-render/react` + `@json-render/shadcn`. Beyond the console, use `@json-render/react-email` for digest emails and `@json-render/mcp` for MCP Apps cards in Claude, ChatGPT, Cursor, and VS Code (Slice 9). Use `@json-render/yaml` and its AI SDK transform to keep the wire format friendly to both AI SDK and Pi turn loops; the combined text/spec transport and exact Pi adapter are **verify at implementation**. Source: [json-render packages, SpecStream, and catalog prompts](https://github.com/vercel-labs/json-render#packages).

## Consequences

- Features gain durable ownership, resumability, consistent evidence, and equal human/agent access; tabs become thin consoles. The cost is more DOs, migrations, run bookkeeping, and observability than a route-based app.
- Exact Agents/Pi pinning reduces storage-format surprises but makes rollback unsafe and upgrades coordinated events. Recovery requires roll-forward fixes and tested backups.
- Pi's approvals gap adds a second runtime and an unproven bridge for Code Mode. Paid/send features must remain blocked rather than weakening approval semantics; non-Code-Mode ship-steps also need Workflow orchestration.
- The canonical router saves model calls but requires endpoint/schema/cost maintenance, cache-miss review, and embedding/model evaluation. Provider drift can invalidate templates and estimates.
- Pi-native orchestration and console transports need spikes because current agents-as-tools examples target Think/AIChatAgent. The AI SDK fallback increases test surface and must not silently change durability or approval behavior.
- Channel parity, agent signup metering, and per-feature registry enforcement add review work to every slice, but prevent new UI-only features from bypassing the agentic architecture.
- Generative UI makes answers consistent and actionable across channels, but catalog maintenance is a real cost: every new component family adds design, schema, renderer, test, and prompt surface. Agents degrade gracefully to plain text when no component fits; approval still requires the server-side durable runtime.
