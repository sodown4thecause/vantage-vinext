import { isPromoSpam, mentionsQuery, plainQuery, redditQuery } from "@/lib/collectors/relevance";
import { canonicalUrl } from "@/lib/collectors/firecrawl-forum-sweep";
import type {
  CollectedConversation,
  Collector,
  CollectorContext,
  CollectorDeps,
  CollectorResult,
} from "@/lib/collectors/types";
import { crawl4aiMarkdown, hasCrawl4aiConfig } from "@/lib/crawl4ai/client";
import { readRedditThread, searchRedditPages } from "@/lib/crawl4ai/reddit";
import { alexandriaRedditSearch } from "@/lib/firecrawl/alexandria";
import { hasFirecrawlApiKey } from "@/lib/firecrawl/search";
import { isPaidCallDenied } from "@/lib/providers/paid-call";
import { tinyfishApiKey, tinyfishFetch, tinyfishSearch } from "@/lib/tinyfish/client";
import { hasTregToken } from "@/lib/treg/client";

const MAX_QUERIES = 5;
const MAX_LIMIT = 20;
const DEFAULT_LIMIT = 10;
const DEFAULT_LOOKBACK_HOURS = 168;
const MAX_RECENCY_MINUTES = 43_200;
/** One paid page each, so one search cannot use up the day's calls. */
const MAX_THREADS_PER_SEARCH = 5;
/** Reddit refusing this many threads in a row will refuse the rest. */
const MAX_REFUSALS = 2;

type ContentMode = "auto" | "crawl4ai" | "tinyfish" | "snippet";
const CONTENT_MODES: readonly ContentMode[] = ["auto", "crawl4ai", "tinyfish", "snippet"];

type Candidate = {
  url: string;
  title: string;
  snippet: string;
  query: string;
  author?: string;
  postedAt?: string;
  provider: "crawl4ai" | "firecrawl_alexandria" | "tinyfish";
  /** Full post text when discovery already returned it; no enrichment needed. */
  body?: string;
};

function strings(value: unknown, max: number): string[] {
  if (typeof value === "string") value = [value];
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === "string")
    .map(v => v.replace(/\s+/g, " ").trim())
    .filter(v => v.length >= 2 && v.length <= 100))].slice(0, max);
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function parseContentMode(value: unknown): ContentMode {
  return typeof value === "string" && (CONTENT_MODES as readonly string[]).includes(value)
    ? value as ContentMode
    : "auto";
}

function parseDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "provider failed";
}

function isTerminal(error: unknown, signal?: AbortSignal): boolean {
  signal?.throwIfAborted();
  return isPaidCallDenied(error) || (error instanceof Error && error.name === "AbortError");
}

function isRedditPostUrl(url: string): boolean {
  return url.startsWith("https://www.reddit.com/comments/");
}

function epochIso(seconds: unknown): string | undefined {
  const date = new Date(typeof seconds === "number" ? seconds * 1000 : NaN);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function candidate(
  id: string, title: string, body: string, postedAt: string | undefined, query: string, provider: Candidate["provider"], author?: string,
): Candidate {
  const url = `https://www.reddit.com/comments/${id}/`;
  return {
    url, title: title || url, snippet: body || title, query, provider,
    ...(author ? { author } : {}),
    ...(postedAt ? { postedAt } : {}),
    ...(body ? { body } : {}),
  };
}

function alexandriaRow(row: Record<string, unknown>, query: string): Candidate | undefined {
  const { id: rawId, title, selftext, author, created_utc: createdUtc } = row;
  const id = typeof rawId === "string" ? rawId.replace(/^t3_/, "").toLowerCase() : "";
  if (!/^[a-z0-9]+$/.test(id)) return;
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  return candidate(id, text(title), text(selftext), epochIso(createdUtc), query, "firecrawl_alexandria", text(author) || undefined);
}

/**
 * One query down the provider ladder: Crawl4AI through treg -> Firecrawl
 * Alexandria -> TinyFish search. AnyAPI is for X only. Only configured providers are tried; a failure moves to the
 * next one and is recorded. A denied paid call is terminal.
 */
async function discover(
  query: string, limit: number, recencyMinutes: number, ctx: CollectorContext, deps: CollectorDeps, failures: string[],
  known: ReadonlyMap<string, unknown>,
  /** Threads already paid for in this run. Null when the read failed. */
  opened: Map<string, Candidate | null>,
): Promise<Candidate[]> {
  const env = deps.env ?? process.env;
  const shared = {
    env,
    context: { workspaceId: ctx.workspaceId, sourceKey: ctx.sourceId },
    ...(ctx.signal ? { signal: ctx.signal } : {}),
    ...(deps.gate ? { gate: deps.gate } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  };
  const ladder: Array<[string, () => Promise<Candidate[]>]> = [];
  const timeframe = recencyMinutes <= 1_440 ? "day" : recencyMinutes <= 10_080 ? "week" : "month";
  if (hasTregToken(env)) {
    ladder.push(["crawl4ai", async () => {
      const links = (await searchRedditPages(redditQuery(query), timeframe, shared))
        .filter(link => !known.has(`https://www.reddit.com/comments/${link.id}/`));
      // Reddit matches loosely, so the titles that name the topic are read first.
      const onTopic = (link: { title: string }) => Number(mentionsQuery(query, link.title));
      links.sort((a, b) => onTopic(b) - onTopic(a));
      const read: Candidate[] = [];
      let refusals = 0;
      for (const link of links.slice(0, Math.min(limit, MAX_THREADS_PER_SEARCH))) {
        const before = opened.get(link.id);
        if (before === null) continue;
        if (before) {
          read.push({ ...before, query });
          continue;
        }
        opened.set(link.id, null);
        try {
          const thread = await readRedditThread(link.url, shared);
          const found = candidate(link.id, thread.title, thread.body, thread.postedAt, query, "crawl4ai", thread.author);
          opened.set(link.id, found);
          read.push(found);
          refusals = 0;
        } catch (error) {
          if (isTerminal(error, ctx.signal)) throw error;
          failures.push(`crawl4ai: ${link.url}: ${errorMessage(error)}`);
          if (++refusals === MAX_REFUSALS) break;
        }
      }
      if (links.length && !read.length) throw new Error("No Reddit thread could be read");
      return read;
    }]);
  }
  if (hasFirecrawlApiKey(env)) {
    ladder.push(["alexandria", async () => {
      const rows = await alexandriaRedditSearch(plainQuery(query), timeframe, shared);
      return rows.flatMap(row => alexandriaRow(row, query) ?? []);
    }]);
  }
  // TinyFish search is not metered, so capped live scans turn it off.
  if (ctx.config.unmetered !== false && (tinyfishApiKey(env) || !ladder.length)) {
    ladder.push(["search", async () => {
      const response = await tinyfishSearch(plainQuery(query), {
        includeDomains: "reddit.com",
        recencyMinutes,
        limit,
        env,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      });
      return response.results.flatMap(item => {
        const url = canonicalUrl(item.url);
        if (!url || !isRedditPostUrl(url)) return [];
        const postedAt = parseDate(item.date);
        return [{
          url,
          title: item.title.trim() || url,
          snippet: item.snippet.trim() || item.title.trim(),
          query,
          provider: "tinyfish" as const,
          ...(postedAt ? { postedAt } : {}),
        }];
      });
    }]);
  }

  for (const [name, search] of ladder) {
    try {
      return await search();
    } catch (error) {
      if (isTerminal(error, ctx.signal)) throw error;
      failures.push(`${name}: ${errorMessage(error)}`);
    }
  }
  return [];
}

/**
 * `reddit` collector: discovers public Reddit threads (see `discover`),
 * canonicalizes/dedupes post URLs, and enriches posts that came without body
 * text through Crawl4AI MCP -> TinyFish Fetch -> search snippet in order.
 * Search snippets remain valid evidence when enrichment fails; failures are
 * recorded and the result is marked partial.
 */
export const redditCollector: Collector = {
  name: "reddit",
  async run(ctx: CollectorContext, deps: CollectorDeps = {}): Promise<CollectorResult> {
    ctx.signal?.throwIfAborted();
    const queries = strings(ctx.config.queries ?? ctx.config.query, MAX_QUERIES);
    if (!queries.length) throw new Error("Reddit collector needs a search phrase of 2 to 100 characters");
    const limit = clampNumber(ctx.config.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const recencyMinutes = ctx.config.recencyMinutes !== undefined
      ? clampNumber(ctx.config.recencyMinutes, DEFAULT_LOOKBACK_HOURS * 60, 1, MAX_RECENCY_MINUTES)
      : clampNumber(
        ctx.config.lookbackHours === undefined ? undefined : Number(ctx.config.lookbackHours) * 60,
        DEFAULT_LOOKBACK_HOURS * 60,
        1,
        MAX_RECENCY_MINUTES,
      );
    const mode = parseContentMode(ctx.config.content);
    const env = deps.env ?? process.env;
    const failures: string[] = [];

    const byUrl = new Map<string, Candidate>();
    const rejected = new Set<string>();
    const opened = new Map<string, Candidate | null>();
    for (const query of queries) {
      if (byUrl.size >= limit) break;
      for (const found of await discover(query, limit, recencyMinutes, ctx, deps, failures, byUrl, opened)) {
        if (byUrl.size >= limit) break;
        // Before the cap, so promotion cannot take the places of later topics.
        // Every provider is asked for plain words, so hold each result to the full topic.
        const text = `${found.title} ${found.body ?? found.snippet}`;
        if (ctx.config.openings === true && (isPromoSpam(text) || !mentionsQuery(query, text))) {
          rejected.add(found.url);
          continue;
        }
        if (!byUrl.has(found.url)) byUrl.set(found.url, found);
      }
    }

    const candidates = [...byUrl.values()];
    const texts = new Map<string, string>();
    const bare = candidates.filter(item => !item.body);
    if (mode !== "snippet" && bare.length) {
      const pending: Candidate[] = [];
      if (mode === "auto" || mode === "crawl4ai") {
        if (hasCrawl4aiConfig(env)) {
          for (const candidate of bare) {
            try {
              const result = await crawl4aiMarkdown(candidate.url, {
                env,
                ...(ctx.signal ? { signal: ctx.signal } : {}),
                ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
              });
              if (result.success && result.markdown.trim()) {
                texts.set(candidate.url, result.markdown);
              } else {
                failures.push(`crawl4ai: ${candidate.url}: empty or failed markdown`);
                pending.push(candidate);
              }
            } catch (error) {
              if (isTerminal(error, ctx.signal)) throw error;
              failures.push(`crawl4ai: ${candidate.url}: ${errorMessage(error)}`);
              pending.push(candidate);
            }
          }
        } else {
          if (mode === "crawl4ai") {
            failures.push("crawl4ai: CRAWL4AI_MCP_URL and CRAWL4AI_AUTH_TOKEN are required");
          }
          pending.push(...bare);
        }
      } else {
        pending.push(...bare);
      }

      if (pending.length) {
        try {
          const fetched = await tinyfishFetch(pending.map(candidate => candidate.url), {
            format: "markdown",
            env,
            ...(ctx.signal ? { signal: ctx.signal } : {}),
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          });
          const pages = new Map<string, string>();
          for (const page of fetched.results) {
            if (!page.text.trim()) continue;
            for (const raw of [page.url, page.finalUrl]) {
              if (!raw) continue;
              const key = canonicalUrl(raw);
              if (key) pages.set(key, page.text);
            }
          }
          for (const candidate of pending) {
            const text = pages.get(candidate.url);
            if (text) texts.set(candidate.url, text);
            else failures.push(`tinyfish-fetch: ${candidate.url}: no content`);
          }
          for (const failure of fetched.errors) failures.push(`tinyfish-fetch: ${failure}`);
        } catch (error) {
          if (isTerminal(error, ctx.signal)) throw error;
          failures.push(`tinyfish-fetch: ${errorMessage(error)}`);
        }
      }
    }

    const conversations: CollectedConversation[] = candidates.map(candidate => ({
      url: candidate.url,
      title: candidate.title,
      text: texts.get(candidate.url) ?? candidate.snippet ?? candidate.title,
      ...(candidate.author ? { author: candidate.author } : {}),
      ...(candidate.postedAt ? { postedAt: candidate.postedAt } : {}),
      provenance: {
        provider: candidate.provider,
        sourceType: "reddit",
        mocked: false,
        query: candidate.query,
      },
    }));

    return {
      conversations,
      // A post off-topic for one search but kept by another was not dropped.
      dropped: [...rejected].filter(url => !byUrl.has(url)).length,
      ...(failures.length ? { partial: true, failures } : {}),
      nextState: { cursor: null },
    };
  },
};
