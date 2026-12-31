import { firecrawlForumSweep, type ForumSweepConfig } from "@/lib/firecrawl/forum-sweep";
import { FORUM_PACKAGES_BY_ID, gtmSubredditPackage, type ForumPackage } from "@/lib/firecrawl/forum-packages";
import { isThreadPage, linkedInTitle } from "@/lib/collectors/thread-pages";
import { isPublicHttpUrl } from "@/lib/http/public-fetch";
import type { CollectedConversation, Collector, CollectorContext, CollectorDeps, CollectorResult } from "@/lib/collectors/types";

/** Drops fragments and tracking parameters so the same thread is one conversation. */
export function canonicalUrl(raw: string): string | undefined {
  if (!isPublicHttpUrl(raw)) return;
  const url = new URL(raw);
  // Post IDs are site-wide. The subreddit, slug, comment ID and permalink
  // query describe the evidence location, not a different discussion.
  if (["reddit.com", "www.reddit.com", "old.reddit.com"].includes(url.hostname)) {
    const post = /^\/(?:r\/[a-z0-9_]+\/)?comments\/([a-z0-9]+)(?:\/[^/]+(?:\/[a-z0-9]+)?)?\/?$/i.exec(url.pathname);
    if (post) return `https://www.reddit.com/comments/${post[1]!.toLowerCase()}/`;
  }
  url.hash = "";
  // LinkedIn serves one post under country hosts, with tracking in the query.
  if (/^([a-z]{2}\.|www\.)?linkedin\.com$/.test(url.hostname)) {
    url.hostname = "www.linkedin.com";
    url.search = "";
  }
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|ref$|ref_src$|fbclid$|gclid$|mc_)/i.test(key)) url.searchParams.delete(key);
  }
  url.protocol = "https:";
  return url.toString();
}

function strings(value: unknown, max: number): string[] {
  if (typeof value === "string") value = [value];
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === "string")
    .map(v => v.replace(/\s+/g, " ").trim()).filter(v => v.length >= 2 && v.length <= 100))].slice(0, max);
}

function packagesFromConfig(config: Record<string, unknown>): ForumPackage[] | undefined {
  const ids = strings(config.packages, 5);
  const packages: ForumPackage[] = [];
  for (const id of ids) {
    if (id === "gtm-subreddits") {
      // Tracked subreddit list supplied by the profile/onboarding agent's proposed sources.
      packages.push(gtmSubredditPackage(strings(config.subreddits, 25)));
    } else {
      const pack = FORUM_PACKAGES_BY_ID[id];
      if (!pack) throw new Error(`Unknown forum package: ${id}`);
      packages.push(pack);
    }
  }
  return packages.length ? packages : undefined;
}

/**
 * `firecrawl-forum-sweep` collector (issue #10): dev forums, AI forums and
 * subreddits via metered Firecrawl web search. Owning agent:
 * `GtmCollectorAgent`; output feeds `FiveSignalScorerAgent` with the same
 * provenance shape as the X collector.
 */
export const firecrawlForumSweepCollector: Collector = {
  name: "firecrawl-forum-sweep",
  async run(ctx: CollectorContext, deps: CollectorDeps = {}): Promise<CollectorResult> {
    ctx.signal?.throwIfAborted();
    const queries = strings(ctx.config.queries ?? ctx.config.query, 5);
    if (!queries.length) throw new Error("Forum sweep needs a search phrase of 2 to 100 characters");
    const config: ForumSweepConfig = {
      queries,
      limit: Math.min(20, Math.max(1, Math.floor(Number(ctx.config.limit) || 10))),
      lookbackHours: Math.min(720, Math.max(1, Math.floor(Number(ctx.config.lookbackHours) || 168))),
      ...(packagesFromConfig(ctx.config) ? { packages: packagesFromConfig(ctx.config) } : {}),
    };
    const result = await firecrawlForumSweep(config, {
      context: { workspaceId: ctx.workspaceId, sourceKey: ctx.sourceId },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      ...(deps.gate ? { gate: deps.gate } : {}),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.env ? { env: deps.env } : {}),
      ...(deps.env?.FIRECRAWL_API_KEY !== undefined ? { apiKey: deps.env.FIRECRAWL_API_KEY } : {}),
      ...(deps.env?.FIRECRAWL_CREDIT_USD !== undefined ? { creditUsd: Number(deps.env.FIRECRAWL_CREDIT_USD) } : {}),
    });
    const seen = new Set<string>();
    const conversations: CollectedConversation[] = [];
    let dropped = 0;
    for (const hit of result.hits) {
      const url = canonicalUrl(hit.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      if (!isThreadPage(url)) {
        dropped += 1;
        continue;
      }
      const linkedIn = url.startsWith("https://www.linkedin.com/");
      let sourceUrl: string | undefined;
      if (url.startsWith("https://www.reddit.com/comments/")) {
        // Reddit identifies comments by path; no query or fragment is needed.
        const evidence = new URL(hit.url);
        const clean = `https://${evidence.hostname}${evidence.pathname}`;
        if (clean !== url) sourceUrl = clean;
      }
      conversations.push({
        url,
        title: linkedIn ? linkedInTitle(hit.title) : hit.title || hit.url,
        text: hit.snippet,
        ...(hit.date ? { postedAt: hit.date } : {}),
        provenance: { provider: "firecrawl_search", sourceType: "web_search", mocked: false,
          ...(sourceUrl ? { sourceUrl } : {}),
          packageId: hit.packageId, query: hit.query },
      });
    }
    return {
      conversations,
      dropped,
      ...(result.failures.length ? { partial: true,
        failures: result.failures.map(f => `${f.packageId}: ${f.error}`) } : {}),
      // Search indexes date at day granularity; the next run overlaps by a day
      // upstream. Cursor is the run start so Slice 4's scheduler can resume.
      nextState: { cursor: new Date().toISOString() },
    };
  },
};
