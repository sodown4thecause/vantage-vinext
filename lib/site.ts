/**
 * Public identity of the hosted service: one place for the name and the
 * absolute origin used by robots.txt, sitemap.xml, RSS and llms.txt.
 * "Vantage" is the internal repo name and never appears on public routes.
 */
export const SITE_NAME = "ContextForDev";

/** Honest default origin when no env var is configured: the hosted service. */
export const PRODUCTION_SITE_URL = "https://contextfor.dev";
const DEFAULT_SITE_URL = PRODUCTION_SITE_URL;

/**
 * Absolute origin for canonical URLs, sitemaps and feeds. SITE_URL wins, then
 * the two NEXT_PUBLIC_* names left over from earlier deploys. Unparseable
 * values — and anything that is not an http(s) web origin, like mailto: —
 * are skipped, not trusted; a qualifying value contributes only its bare
 * origin, so absoluteUrl() can never concatenate a stray path or query into
 * a public URL. The root layout builds `new URL(siteUrl())` at import time,
 * so one bad env var must never 500 every page. Deliberately not mirrored
 * from `lib/auth/server.ts`, whose baseURL has its own BETTER_AUTH_URL-first
 * chain and a localhost default.
 */
export function siteUrl(): string {
  for (const candidate of [
    process.env.SITE_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.NEXT_PUBLIC_APP_URL,
  ]) {
    const value = candidate?.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      return url.origin;
    } catch {
      continue;
    }
  }
  return DEFAULT_SITE_URL;
}

export function absoluteUrl(path = "/"): string {
  return `${siteUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}

/**
 * Only the production origin may be crawled and indexed. Staging runs on its
 * default workers.dev host and local/preview origins are non-production too;
 * everything else fails closed to noindex.
 */
export function isProductionSite(): boolean {
  return siteUrl() === PRODUCTION_SITE_URL;
}
