import type { AdapterEnv } from "@/lib/env";
import { fetchPublicText, isPublicHttpUrl } from "@/lib/http/public-fetch";

/**
 * TinyFish search + fetch adapters. Responses are untrusted data: only
 * validated, size-capped shapes leave this module and errors never carry API
 * keys or raw provider bodies.
 */
export const TINYFISH_SEARCH_URL = "https://api.search.tinyfish.ai";
export const TINYFISH_FETCH_URL = "https://api.fetch.tinyfish.ai";
export const MAX_TINYFISH_SEARCH_RESULTS = 50;
export const MAX_TINYFISH_FETCH_URLS = 10;

export type TinyfishFetch = (input: string, init?: RequestInit) => Promise<Response>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const cleanString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

const numberValue = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export function tinyfishApiKey(env: AdapterEnv = process.env): string | undefined {
  // Prefer the vendor's canonical name; accept the older underscore alias.
  return cleanString(env.TINYFISH_API_KEY) ?? cleanString(env.TINY_FISH_API_KEY);
}

export function hasTinyfishApiKey(env: AdapterEnv = process.env): boolean {
  return Boolean(tinyfishApiKey(env));
}

export type TinyfishSearchResultItem = {
  position: number;
  siteName?: string;
  title: string;
  snippet: string;
  url: string;
  date?: string;
};

export type TinyfishSearchResponse = {
  query: string;
  results: TinyfishSearchResultItem[];
  totalResults?: number;
  page?: number;
};

export type TinyfishSearchOptions = {
  purpose?: string;
  location?: string;
  language?: string;
  includeDomains?: string | readonly string[];
  excludeDomains?: string | readonly string[];
  recencyMinutes?: number;
  afterDate?: string;
  beforeDate?: string;
  page?: number;
  domainType?: string;
  limit?: number;
  apiKey?: string;
  env?: AdapterEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: TinyfishFetch;
};

function domainList(value: string | readonly string[] | undefined): string | undefined {
  if (value === undefined) return undefined;
  const items = (Array.isArray(value) ? value : [value])
    .map(item => cleanString(item))
    .filter((item): item is string => Boolean(item))
    .slice(0, 20);
  return items.length ? items.join(",") : undefined;
}

export async function tinyfishSearch(
  query: string,
  opts: TinyfishSearchOptions = {},
): Promise<TinyfishSearchResponse> {
  opts.signal?.throwIfAborted();
  const env = opts.env ?? process.env;
  const key = cleanString(opts.apiKey) ?? tinyfishApiKey(env);
  if (!key) throw new Error("TINY_FISH_API_KEY is not configured");
  const q = query.trim();
  if (!q) throw new Error("TinyFish search needs a query");

  const params = new URLSearchParams({ query: q });
  const setIf = (name: string, value: string | undefined) => {
    if (value) params.set(name, value);
  };
  setIf("purpose", cleanString(opts.purpose));
  setIf("location", cleanString(opts.location));
  setIf("language", cleanString(opts.language));
  setIf("include_domains", domainList(opts.includeDomains));
  setIf("exclude_domains", domainList(opts.excludeDomains));
  if (opts.recencyMinutes !== undefined && Number.isFinite(opts.recencyMinutes) && opts.recencyMinutes > 0) {
    params.set("recency_minutes", String(Math.floor(opts.recencyMinutes)));
  }
  setIf("after_date", cleanString(opts.afterDate));
  setIf("before_date", cleanString(opts.beforeDate));
  if (opts.page !== undefined && Number.isFinite(opts.page) && opts.page > 0) {
    params.set("page", String(Math.floor(opts.page)));
  }
  setIf("domain_type", cleanString(opts.domainType));

  const { response, text } = await fetchPublicText(`${TINYFISH_SEARCH_URL}?${params.toString()}`, {
    method: "GET",
    headers: { "X-API-Key": key, Accept: "application/json" },
    signal: opts.signal,
    cache: "no-store",
  }, 1_000_000, opts.fetchImpl ?? fetch, opts.timeoutMs ?? 20_000);
  if (!response.ok) throw new Error(`TinyFish search failed (${response.status})`);
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { throw new Error("Invalid TinyFish search response"); }
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    throw new Error("Invalid TinyFish search response");
  }
  opts.signal?.throwIfAborted();

  const requestedLimit = opts.limit === undefined ? 20 : Math.floor(opts.limit);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(MAX_TINYFISH_SEARCH_RESULTS, Math.max(1, requestedLimit))
    : 20;
  const results: TinyfishSearchResultItem[] = [];
  const rawRows = payload.results.slice(0, 200);
  for (const [index, raw] of rawRows.entries()) {
    if (!isRecord(raw)) continue;
    const url = cleanString(raw.url);
    if (!url || !isPublicHttpUrl(url)) continue;
    const siteName = cleanString(raw.site_name);
    const date = cleanString(raw.date);
    results.push({
      position: numberValue(raw.position) ?? index + 1,
      ...(siteName ? { siteName } : {}),
      title: cleanString(raw.title) ?? "",
      snippet: cleanString(raw.snippet) ?? "",
      url,
      ...(date ? { date } : {}),
    });
    if (results.length >= limit) break;
  }
  const totalResults = numberValue(payload.total_results);
  const page = numberValue(payload.page);
  return {
    query: cleanString(payload.query) ?? q,
    results,
    ...(totalResults !== undefined ? { totalResults } : {}),
    ...(page !== undefined ? { page } : {}),
  };
}

export type TinyfishFetchFormat = "markdown" | "html" | "json";
const FETCH_FORMATS: readonly TinyfishFetchFormat[] = ["markdown", "html", "json"];

export type TinyfishPage = {
  url: string;
  finalUrl?: string;
  title?: string;
  description?: string;
  language?: string;
  format?: string;
  text: string;
  author?: string;
  publishedDate?: string;
};

export type TinyfishFetchResult = {
  results: TinyfishPage[];
  errors: string[];
};

export type TinyfishFetchOptions = {
  format?: TinyfishFetchFormat;
  purpose?: string;
  apiKey?: string;
  env?: AdapterEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: TinyfishFetch;
};

export async function tinyfishFetch(
  urls: readonly string[],
  opts: TinyfishFetchOptions = {},
): Promise<TinyfishFetchResult> {
  opts.signal?.throwIfAborted();
  const env = opts.env ?? process.env;
  const key = cleanString(opts.apiKey) ?? tinyfishApiKey(env);
  if (!key) throw new Error("TINY_FISH_API_KEY is not configured");
  if (opts.format !== undefined && !FETCH_FORMATS.includes(opts.format)) {
    throw new Error("Unsupported TinyFish fetch format");
  }
  const unique = [...new Set(urls.map(url => url.trim()).filter(url => isPublicHttpUrl(url)))];
  const capped = unique.slice(0, MAX_TINYFISH_FETCH_URLS);
  if (!capped.length) throw new Error("TinyFish fetch needs at least one public URL");
  const purpose = cleanString(opts.purpose);
  const body = {
    urls: capped,
    ...(opts.format ? { format: opts.format } : {}),
    ...(purpose ? { purpose } : {}),
  };

  const { response, text } = await fetchPublicText(TINYFISH_FETCH_URL, {
    method: "POST",
    headers: { "X-API-Key": key, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: opts.signal,
    cache: "no-store",
  }, 2_000_000, opts.fetchImpl ?? fetch, opts.timeoutMs ?? 30_000);
  if (!response.ok) throw new Error(`TinyFish fetch failed (${response.status})`);
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { throw new Error("Invalid TinyFish fetch response"); }
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    throw new Error("Invalid TinyFish fetch response");
  }
  opts.signal?.throwIfAborted();

  const results: TinyfishPage[] = [];
  for (const raw of payload.results.slice(0, MAX_TINYFISH_FETCH_URLS)) {
    if (!isRecord(raw)) continue;
    const url = cleanString(raw.url) ?? cleanString(raw.final_url);
    if (!url || typeof raw.text !== "string") continue;
    const finalUrl = cleanString(raw.final_url);
    const title = cleanString(raw.title);
    const description = cleanString(raw.description);
    const language = cleanString(raw.language);
    const format = cleanString(raw.format);
    const author = cleanString(raw.author);
    const publishedDate = cleanString(raw.published_date);
    results.push({
      url,
      ...(finalUrl ? { finalUrl } : {}),
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(language ? { language } : {}),
      ...(format ? { format } : {}),
      text: raw.text,
      ...(author ? { author } : {}),
      ...(publishedDate ? { publishedDate } : {}),
    });
    if (results.length >= MAX_TINYFISH_FETCH_URLS) break;
  }
  const errors: string[] = [];
  if (Array.isArray(payload.errors)) {
    for (const raw of payload.errors.slice(0, MAX_TINYFISH_FETCH_URLS)) {
      const message = typeof raw === "string"
        ? cleanString(raw)
        : isRecord(raw) ? cleanString(raw.error) ?? cleanString(raw.message) : undefined;
      errors.push(message ? message.slice(0, 200) : "TinyFish fetch error");
    }
  }
  return { results, errors };
}
