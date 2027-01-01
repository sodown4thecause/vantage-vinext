import { tregPaidCall, type TregOptions } from "@/lib/treg/client";

/**
 * Public Reddit pages as text, through Crawl4AI on treg. Page text is untrusted
 * data. Replies load separately on Reddit, so only the post itself is read.
 */
export const CRAWL4AI_PAGE_MAX_USD = 0.004;
const CREDIT_USD = 0.001;
/** Shorter than the client's 30 seconds, so a slow page is an answer and is not charged. */
const PAGE_TIMEOUT_SECONDS = 25;
const MAX_BODY_CHARS = 8_000;
const MAX_TITLE_CHARS = 300;

export type RedditLink = { id: string; title: string; url: string };
export type RedditThread = { title: string; body: string; author?: string; postedAt?: string };

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const unescape = (value: string) => value.replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, "$1");
const cleanTitle = (value: string) => unescape(value).replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS);

async function readPage(url: string, action: string, opts: TregOptions): Promise<string> {
  const response = await tregPaidCall({
    endpoint: "crawl4ai.web.scrape",
    action,
    maxUsd: CRAWL4AI_PAGE_MAX_USD,
    // A stored copy would make "2h ago" wrong.
    body: { url, format: "md", bypass_cache: true, timeout: PAGE_TIMEOUT_SECONDS },
    costOf: (body) => {
      const credits = record(record(body).usage).credits;
      return typeof credits === "number" ? credits * CREDIT_USD : undefined;
    },
  }, opts);
  const { ok, markdown } = record(record(response).data);
  if (ok !== true || typeof markdown !== "string") throw new Error("Invalid Crawl4AI response");
  return markdown;
}

/** The newest posts Reddit's own search finds. */
export async function searchRedditPages(
  query: string, timeframe: "day" | "week" | "month", opts: TregOptions = {},
): Promise<RedditLink[]> {
  const params = new URLSearchParams({ q: query, type: "posts", sort: "new", t: timeframe });
  const markdown = await readPage(`https://www.reddit.com/search/?${params}`, "reddit_search", opts);
  const links = new Map<string, RedditLink>();
  // Post titles are headings; promoted posts, communities and profiles are not.
  for (const match of markdown.matchAll(/^## \[(.+)\]\((?:https:\/\/www\.reddit\.com)?(\/r\/\w+\/comments\/([a-z0-9]+)\/[^/)\s]*\/?)\)\s*$/gm)) {
    const [, title, path, id] = match as unknown as [string, string, string, string];
    if (!links.has(id)) links.set(id, { id, title: cleanTitle(title), url: `https://www.reddit.com${path}` });
  }
  // The search tabs prove this is a result page and not a login or check page.
  if (!links.size && !markdown.includes("[Posts](/search/")) throw new Error("Unreadable Reddit search page");
  return [...links.values()];
}

const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, mo: 30 * 86_400_000, y: 365 * 86_400_000 };

function postedAt(header: string): string | undefined {
  if (/•\s*just now/i.test(header)) return new Date().toISOString();
  const [, count, unit] = /•\s*(\d+)\s*(mo|m|h|d|y)[a-z]*\.?\s+ago/i.exec(header) ?? [];
  if (!count || !unit) return undefined;
  return new Date(Date.now() - Number(count) * UNIT_MS[unit.toLowerCase()]!).toISOString();
}

export async function readRedditThread(url: string, opts: TregOptions = {}): Promise<RedditThread> {
  const markdown = await readPage(url, "reddit_thread", opts);
  const heading = /^# (.+)$/m.exec(markdown);
  if (!heading) throw new Error("Unreadable Reddit thread");
  const header = markdown.slice(0, heading.index);
  const author = /\]\(https:\/\/www\.reddit\.com\/user\/([\w-]+)\/?\)/.exec(header)?.[1];
  const posted = postedAt(header);
  const body = markdown.slice(heading.index + heading[0].length)
    .split(/\n-[ \t]*\n-[ \t]*\n-[ \t]*\n|\n-\s+\[Reddit, Inc\./)[0]!
    .replace(/^\s*\[[^\]\n]*\]\(\/r\/[^)\n]*f=flair_name[^)\n]*\)\s*$/m, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
  return {
    title: cleanTitle(heading[1]!),
    body: unescape(body).trim().slice(0, MAX_BODY_CHARS),
    ...(author ? { author } : {}),
    ...(posted ? { postedAt: posted } : {}),
  };
}
