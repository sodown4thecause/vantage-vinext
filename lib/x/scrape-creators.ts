import type { AdapterEnv } from "@/lib/env";

/**
 * Scrape Creators fallback adapter seam (issue #10).
 *
 * Fallback only, never frequent polling: 100 free credits, then ~$47/25k
 * credits at 1 credit per request — economics that lose to Scavio's free tier
 * for the hourly GTM collector. The adapter contract is fixed here so the
 * ladder has a stable second rung; the HTTP mapping itself is intentionally
 * NotImplemented until a slice proves Scavio exhaustion in the daily-budget
 * report (per-post bulk providers like twitterapi.io / socialdata.tools stay
 * unwired for the same reason).
 */
export class XProviderNotImplementedError extends Error {
  readonly provider: string;

  constructor(provider: string) {
    super(`X provider "${provider}" adapter is not implemented yet`);
    this.name = "XProviderNotImplementedError";
    this.provider = provider;
  }
}

export function hasScrapeCreatorsApiKey(env: AdapterEnv = process.env): boolean {
  return Boolean(env.SCRAPE_CREATORS_API_KEY?.trim());
}

export type ScrapeCreatorsSearch = {
  query: string;
  cursor?: string;
  signal?: AbortSignal;
};

/** Adapter seam only: throws NotImplemented. Do not wire polling against this rung. */
export async function scrapeCreatorsXSearch(_search: ScrapeCreatorsSearch): Promise<never> {
  throw new XProviderNotImplementedError("scrape-creators");
}
