import type { SeoCapabilityId } from "./types";

export type SeoCapability = {
  id: SeoCapabilityId;
  endpoint: string;
  description: string;
  estimateUsd: 0.05;
};

/** Reviewed v1 SEO templates; GEO templates stay out of the SEO table. */
export const SEO_CAPABILITIES: Record<SeoCapabilityId, SeoCapability> = {
  keyword_gap: {
    id: "keyword_gap",
    endpoint: "/v3/dataforseo_labs/google/domain_intersection/live",
    description:
      "Find keywords two domains rank for and where their search results overlap, using DataForSEO Labs Google domain intersection.",
    estimateUsd: 0.05,
  },
  keyword_volume: {
    id: "keyword_volume",
    endpoint: "/v3/keywords_data/google_ads/search_volume/live",
    description:
      "Get Google Ads monthly search volume, competition, and cost-per-click data for a list of keywords.",
    estimateUsd: 0.05,
  },
  serp_snapshot: {
    id: "serp_snapshot",
    endpoint: "/v3/serp/google/organic/live/advanced",
    description:
      "Capture the current Google organic search results and ranking positions for a query.",
    estimateUsd: 0.05,
  },
  backlink_profile: {
    id: "backlink_profile",
    endpoint: "/v3/backlinks/backlinks/live",
    description:
      "List backlinks pointing to a site or page with link strength, anchor text, and source details.",
    estimateUsd: 0.05,
  },
  referring_domain_pull: {
    id: "referring_domain_pull",
    endpoint: "/v3/backlinks/referring_domains/live",
    description:
      "List domains that link to a target site with referring-domain authority and link metrics.",
    estimateUsd: 0.05,
  },
};

export const SEO_CAPABILITY_IDS = Object.keys(SEO_CAPABILITIES) as SeoCapabilityId[];

/** Sums catalog estimates; any non-empty route costs at least one request estimate. */
export function estimateRouteUsd(ids: readonly SeoCapabilityId[]): number {
  if (ids.length === 0) return 0;
  let total = 0;
  for (const id of ids) {
    const capability = SEO_CAPABILITIES[id];
    if (capability) total += capability.estimateUsd;
  }
  return Math.max(0.05, Math.round(total * 100) / 100);
}
