/**
 * Shared SEO research contracts. Kept in their own module so the chat approval
 * stores and the DataForSEO router can depend on the same shapes.
 */
export type SeoCapabilityId =
  | "keyword_gap"
  | "keyword_volume"
  | "serp_snapshot"
  | "backlink_profile"
  | "referring_domain_pull";

/** AI answer engines DataForSEO can ask. It has no Copilot endpoint. */
export const AI_ENGINES = ["chatgpt", "gemini", "perplexity"] as const;
export type AiEngine = (typeof AI_ENGINES)[number];

export type SeoResearchRequest = {
  question: string;
  site: string;
  market: string;
  capability?: string;
};

export type SeoResearchPlan = {
  capabilities: SeoCapabilityId[];
  estimateUsd: number;
  tier: 1 | 2 | 3 | 4;
  reason: string;
};
