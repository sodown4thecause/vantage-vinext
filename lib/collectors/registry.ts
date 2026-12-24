import { crawl4aiCollector } from "@/lib/collectors/crawl4ai";
import { firecrawlForumSweepCollector } from "@/lib/collectors/firecrawl-forum-sweep";
import { fixtureWatchlistCollector } from "@/lib/collectors/fixture-watchlist";
import { redditCollector } from "@/lib/collectors/reddit";
import type { Collector } from "@/lib/collectors/types";
import { xCollector } from "@/lib/collectors/x";

/**
 * Collector registry — light Slice 10 subset of the OpenNext
 * `lib/collectors/registry.ts`. Owning agent: `GtmCollectorAgent`
 * (docs/adr/agentic-workspace.md). No cron here: Slice 4 owns scheduling,
 * Slice 3/7 wires the paid-call gate + Neon persistence. Remaining upstream
 * collectors (hn, rss, …) register here as their slices land.
 */
export const collectors = {
  // Reddit discovery (AnyAPI, then Alexandria, then TinyFish) with optional Crawl4AI/TinyFish enrichment.
  reddit: redditCollector,
  // Explicit-URL markdown crawl through the Crawl4AI MCP server.
  crawl4ai: crawl4aiCollector,
  "firecrawl-forum-sweep": firecrawlForumSweepCollector,
  // Free, non-production sample lane for the watchlist executor (issue #85).
  "fixture-watchlist": fixtureWatchlistCollector,
  x: xCollector,
} as const satisfies Record<string, Collector>;

export type CollectorName = keyof typeof collectors;

export const allCollectors: Collector[] = Object.values(collectors);

export function getCollector(name: string): Collector | undefined {
  return (collectors as Record<string, Collector>)[name];
}
