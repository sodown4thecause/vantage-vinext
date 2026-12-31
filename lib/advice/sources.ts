import type { Tier } from "./types";

/**
 * The only pages guidance may come from; everything else is ignored. LinkedIn
 * is deliberately absent: no LinkedIn page is fetched.
 */
type Source = {
  host: string;
  /** Registrable domain, stored with each source. */
  domain: string;
  /** Sites with one owner are one voice. */
  owner: string;
  tier: Tier;
  /** Only these paths count, where the rest of the host is user content. */
  only?: RegExp;
  /** User content inside an otherwise trusted host. */
  except?: RegExp;
};

const source = (tier: Tier, owner: string, host: string, domain = host, extra: Pick<Source, "only" | "except"> = {}): Source =>
  ({ host, domain, owner, tier, ...extra });

const SOURCES: readonly Source[] = [
  source(1, "google", "developers.google.com", "google.com"),
  source(1, "google", "blog.google"),
  source(1, "microsoft", "blogs.bing.com", "bing.com"),
  source(1, "openai", "platform.openai.com", "openai.com"),
  source(1, "openai", "help.openai.com", "openai.com"),
  source(1, "perplexity", "docs.perplexity.ai", "perplexity.ai"),
  source(1, "reddit", "redditinc.com"),
  source(1, "reddit", "support.reddithelp.com", "reddithelp.com", { except: /\/community\// }),
  source(1, "x", "help.x.com", "x.com"),
  source(1, "ycombinator", "news.ycombinator.com", "ycombinator.com", { only: /^\/(newsguidelines|newsfaq|showhn)\.html$/ }),
  source(1, "ftc", "ftc.gov"),
  source(2, "arxiv", "arxiv.org"),
  source(2, "acm", "dl.acm.org", "acm.org"),
  source(2, "pew", "pewresearch.org"),
  source(3, "ahrefs", "ahrefs.com"),
  // Semrush owns Search Engine Land, so the two are one voice.
  source(3, "semrush", "semrush.com"),
  source(3, "seer", "seerinteractive.com"),
  source(3, "sparktoro", "sparktoro.com"),
  source(4, "semrush", "searchengineland.com"),
  source(4, "searchenginejournal", "searchenginejournal.com"),
  source(4, "moz", "moz.com", "moz.com", { except: /^\/community\// }),
  source(4, "kevinindig", "kevin-indig.com"),
  source(4, "ipullrank", "ipullrank.com"),
];

export const domainsForTiers = (tiers: readonly Tier[]): string[] =>
  SOURCES.filter((entry) => tiers.includes(entry.tier)).map((entry) => entry.host);

export const ALL_DOMAINS = SOURCES.map((entry) => entry.host);

const owners = new Map(SOURCES.map((entry) => [entry.domain, entry.owner]));
export const ownerOf = (domain: string): string => owners.get(domain) ?? domain;

export type AllowedUrl = { url: string; domain: string; tier: Tier };

/** The canonical form of an allow-listed https page, or null. */
export function sourceFor(value: string): AllowedUrl | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/\.$/, "");
  const entry = SOURCES.find((item) => host === item.host || host.endsWith(`.${item.host}`));
  if (!entry) return null;
  // PDF scrapes are billed per page, so arXiv is read as its abstract and other PDFs are skipped.
  if (entry.host === "arxiv.org") url.pathname = url.pathname.replace(/^\/pdf\/(.+?)(\.pdf)?$/, "/abs/$1");
  if (/\.pdf$/i.test(url.pathname)) return null;
  if (entry.only && !entry.only.test(url.pathname)) return null;
  if (entry.except?.test(url.pathname)) return null;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|ref$)/i.test(key)) url.searchParams.delete(key);
  }
  return { url: url.href, domain: entry.domain, tier: entry.tier };
}
