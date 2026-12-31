import { canonicalUrl } from "@/lib/collectors/firecrawl-forum-sweep";
import { isNeverFetchUrl } from "@/lib/collectors/thread-pages";
import type {
  CollectedConversation,
  Collector,
  CollectorContext,
  CollectorDeps,
  CollectorResult,
} from "@/lib/collectors/types";
import { crawl4aiMarkdown, type Crawl4aiFilter } from "@/lib/crawl4ai/client";
import { isPublicHttpUrl } from "@/lib/http/public-fetch";

const MAX_URLS = 10;
const FILTERS: readonly Crawl4aiFilter[] = ["fit", "raw", "bm25", "llm"];

function clampLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return MAX_URLS;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return MAX_URLS;
  return Math.min(MAX_URLS, Math.max(1, Math.floor(parsed)));
}

function parseFilter(config: Record<string, unknown>): Crawl4aiFilter | undefined {
  const raw = config.f ?? config.filter;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !(FILTERS as readonly string[]).includes(raw)) {
    throw new Error("Unsupported Crawl4AI filter");
  }
  return raw as Crawl4aiFilter;
}

function titleFromMarkdown(markdown: string, fallback: string): string {
  const lines = markdown.split(/\r?\n/).map(line => line.trim());
  for (const line of lines) {
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const title = heading?.[1]?.trim();
    if (title) return title.slice(0, 200);
  }
  const first = lines.find(line => line.length > 0);
  if (first) return first.replace(/^[-*+]\s+/, "").slice(0, 200);
  return fallback;
}

function isRedditUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "reddit.com" || host.endsWith(".reddit.com");
  } catch {
    return false;
  }
}

function isTerminal(error: unknown, signal?: AbortSignal): boolean {
  signal?.throwIfAborted();
  return error instanceof Error && error.name === "AbortError";
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Crawl4AI crawl failed";
}

/**
 * `crawl4ai` collector: fetches an explicit public URL list through the
 * Crawl4AI MCP `md` tool, deduped and capped at 10 URLs. Per-URL failures are
 * recorded and the result is marked partial instead of aborting the batch.
 */
export const crawl4aiCollector: Collector = {
  name: "crawl4ai",
  async run(ctx: CollectorContext, deps: CollectorDeps = {}): Promise<CollectorResult> {
    ctx.signal?.throwIfAborted();
    const f = parseFilter(ctx.config);
    const rawUrls = typeof ctx.config.urls === "string" ? [ctx.config.urls] : ctx.config.urls;
    if (!Array.isArray(rawUrls)) throw new Error("Crawl4AI collector needs at least one public URL");
    const limit = clampLimit(ctx.config.limit);
    const seen = new Set<string>();
    const blocked: string[] = [];
    const entries: Array<{ url: string; sourceUrl?: string }> = [];
    for (const raw of rawUrls) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!isPublicHttpUrl(trimmed)) continue;
      if (isNeverFetchUrl(trimmed)) {
        blocked.push(`${trimmed}: LinkedIn pages are never fetched`);
        continue;
      }
      const canonical = canonicalUrl(trimmed);
      if (!canonical || seen.has(canonical)) continue;
      seen.add(canonical);
      entries.push({ url: canonical, ...(canonical !== trimmed ? { sourceUrl: trimmed } : {}) });
      if (entries.length >= limit) break;
    }
    if (!entries.length) throw new Error(blocked[0] ?? "Crawl4AI collector needs at least one public URL");

    const conversations: CollectedConversation[] = [];
    const failures: string[] = [...blocked];
    for (const entry of entries) {
      if (ctx.signal?.aborted) ctx.signal.throwIfAborted();
      try {
        const result = await crawl4aiMarkdown(entry.url, {
          ...(f ? { f } : {}),
          ...(deps.env ? { env: deps.env } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        });
        if (!result.success || !result.markdown.trim()) {
          failures.push(`${entry.url}: crawl failed`);
          continue;
        }
        conversations.push({
          url: entry.url,
          title: titleFromMarkdown(result.markdown, entry.url),
          text: result.markdown,
          provenance: {
            provider: "crawl4ai",
            sourceType: isRedditUrl(entry.url) ? "reddit" : "web_search",
            mocked: false,
            ...(entry.sourceUrl ? { sourceUrl: entry.sourceUrl } : {}),
          },
        });
      } catch (error) {
        if (isTerminal(error, ctx.signal)) throw error;
        failures.push(`${entry.url}: ${errorMessage(error)}`);
      }
    }
    return {
      conversations,
      ...(failures.length ? { partial: true, failures } : {}),
    };
  },
};
