import type { AgentTab } from "@/lib/agents/types";

/**
 * Agent roster metadata (ADR Section 1 + Section 8). Pure data — the node
 * test lane imports this without pulling in Durable Object classes. The
 * class-valued registry for Workers lives in `lib/agents/registry.ts`.
 *
 * `implemented` entries have a real DO class in this repo as of Slice 7;
 * `planned` entries name the owning class, binding and tab now so every tab's
 * ownership is fixed (ADR review checklist), with the class landing in its
 * own slice. Nothing here creates Cloudflare resources: the DO bindings and
 * SQLite migrations are Liam's rule-2 checkpoint, listed in the Slice 7 PR.
 */

export type RosterEntry = {
  /** DO class name; also the SQLite migration class name. */
  className: string;
  /** Environment binding name for the DO namespace. */
  binding: string;
  tab: AgentTab;
  status: "implemented" | "planned";
  /** Feature this agent owns (product-frame.md). */
  owns: string;
};

export const AGENT_ROSTER = [
  { className: "WorkspaceOrchestratorAgent", binding: "WORKSPACE_ORCHESTRATOR", tab: "Shared",
    status: "implemented",
    owns: "Root conversation; drives feature agents as tools with streaming child timelines." },
  { className: "KnowledgeBaseAgent", binding: "KNOWLEDGE_BASE", tab: "Shared",
    status: "planned",
    owns: "Source documents, chunks, citations, grounded search; digest/draft grounding." },
  { className: "NotificationsAgent", binding: "NOTIFICATIONS", tab: "Shared",
    status: "planned",
    owns: "In-app inbox + approved email/push delivery (Liam's call); idempotent fan-out." },

  { className: "UrlOnboardingAgent", binding: "URL_ONBOARDING", tab: "GTM",
    status: "planned",
    owns: "URL onboarding: product profile, competitors, proposed sources, three chat starters." },
  { className: "GtmCollectorAgent", binding: "GTM_COLLECTOR", tab: "GTM",
    status: "implemented",
    owns: "Scheduled budget-aware scans over Firecrawl forum sweeps + X (Scavio) collectors." },
  { className: "FiveSignalScorerAgent", binding: "FIVE_SIGNAL_SCORER", tab: "GTM",
    status: "implemented",
    owns: "Fit/intent/evidence/momentum/timing scoring + draftability, idempotent per scorer version." },
  { className: "MorningDigestAgent", binding: "MORNING_DIGEST", tab: "GTM",
    status: "implemented",
    owns: "Morning digest as a json-render spec with expert-first KB-grounded drafts; no delivery." },

  { className: "SeoResearchAgent", binding: "SEO_RESEARCH", tab: "SEO",
    status: "planned",
    owns: "DataForSEO keywords/SERP/backlinks + GSC via the tiered router; paid-call approvals." },
  { className: "ChatGptGeoAgent", binding: "CHATGPT_GEO", tab: "GEO",
    status: "planned",
    owns: "ChatGPT answer scraping + citation/competitor visibility evidence." },
  { className: "PerplexityGeoAgent", binding: "PERPLEXITY_GEO", tab: "GEO",
    status: "planned",
    owns: "Perplexity responses + citation visibility evidence." },
  { className: "AiOverviewsGeoAgent", binding: "AI_OVERVIEWS_GEO", tab: "GEO",
    status: "planned",
    owns: "Google AI Overviews visibility evidence (SERP endpoint with async AI overview)." },

  { className: "BlogDraftAgent", binding: "BLOG_DRAFT", tab: "Content",
    status: "planned",
    owns: "KB-grounded MDX blog drafts through blader/humanizer (Slice 5 pipeline owner)." },
  { className: "SocialDraftAgent", binding: "SOCIAL_DRAFT", tab: "Content",
    status: "planned",
    owns: "X articles/social copy, grounded + humanized; every external send approved." },
  { className: "OutreachAgent", binding: "OUTREACH", tab: "Content",
    status: "planned",
    owns: "Outreach drafts behind approvals; no autonomous sends, human-posted replies." },
] as const satisfies readonly RosterEntry[];

export type AgentClassName = (typeof AGENT_ROSTER)[number]["className"];

export function rosterByTab(tab: AgentTab): readonly RosterEntry[] {
  return AGENT_ROSTER.filter(entry => entry.tab === tab);
}

export function implementedRoster(): readonly RosterEntry[] {
  return AGENT_ROSTER.filter(entry => entry.status === "implemented");
}

export function plannedRoster(): readonly RosterEntry[] {
  return AGENT_ROSTER.filter(entry => entry.status === "planned");
}

/** Wrangler-shaped binding fragments — the rule-2 checkpoint list, not config. */
export function durableObjectBindings(entries: readonly RosterEntry[] = implementedRoster()) {
  return entries.map(entry => ({ name: entry.binding, class_name: entry.className }));
}

/** Packages the Pi Durable engine is pinned to (ADR Section 2: roll forward only). */
export const AGENT_ENGINE_PACKAGES = {
  agents: "0.33.0",
  "@earendil-works/pi-durable": "1.5.0",
  "@earendil-works/pi-ai": "1.5.0",
  "@earendil-works/pi-schema": "1.5.0",
  "@earendil-works/chord": "1.5.0",
} as const;
