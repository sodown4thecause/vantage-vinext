import { firecrawlCreditUsd } from "@/lib/firecrawl/alexandria";
import { firecrawlCost } from "@/lib/firecrawl/search";
import { fetchPublicText } from "@/lib/http/public-fetch";
import { providerFetch } from "@/lib/treg/client";
import { plainText } from "./text";

export type ScrapedPage = { url: string; title: string; text: string; publishedAt: string | null };

const SCRAPE_URL = "https://api.firecrawl.dev/v2/scrape";
const DATE_KEYS = ["publishedTime", "article:published_time", "datePublished", "og:published_time"];

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const firstString = (value: unknown): string => {
  const item = Array.isArray(value) ? value[0] : value;
  return typeof item === "string" ? item : "";
};

/** One page as markdown, 1 credit: the basic proxy never upgrades to the dearer one. */
export async function scrapePage(url: string, options: {
  /** Not needed when treg holds the key. */
  apiKey?: string;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
}): Promise<ScrapedPage | null> {
  const send = providerFetch({
    provider: "firecrawl", feature: "scrape", internal: true, costOf: firecrawlCost(firecrawlCreditUsd()), fetchImpl: options.fetchImpl,
  });
  const { response, text } = await fetchPublicText(SCRAPE_URL, {
    method: "POST",
    headers: { ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}), "Content-Type": "application/json" },
    body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true, proxy: "basic" }),
  }, 2_000_000, send.fetch, 60_000);
  if (!response.ok) throw new Error(`Firecrawl scrape failed (${response.status})`);
  const data = asRecord(asRecord(JSON.parse(text)).data);
  const metadata = asRecord(data.metadata);
  if (typeof metadata.statusCode === "number" && metadata.statusCode >= 400) return null;
  if (typeof data.markdown !== "string") return null;
  return {
    // Where Firecrawl ended up: the caller checks it against the allow-list again.
    url: firstString(metadata.url) || firstString(metadata.sourceURL) || url,
    title: firstString(metadata.title).slice(0, 300),
    text: plainText(data.markdown),
    publishedAt: DATE_KEYS.map((key) => firstString(metadata[key]).slice(0, 10))
      .find((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)) ?? null,
  };
}
