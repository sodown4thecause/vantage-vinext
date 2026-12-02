/**
 * Public identity of the hosted service: one place for the name and the
 * absolute origin used by robots.txt, sitemap.xml, RSS and llms.txt.
 * "Vantage" is the internal repo name and never appears on public routes.
 */
export const SITE_NAME = "ContextForDev";

/** Honest default origin when no env var is configured: the hosted service. */
const DEFAULT_SITE_URL = "https://contextfor.dev";

/**
 * Absolute origin for canonical URLs, sitemaps and feeds. SITE_URL wins, then
 * the two NEXT_PUBLIC_* names left over from earlier deploys. Unparseable
 * values are skipped, not trusted: the root layout builds
 * `new URL(siteUrl())` at import time, so one bad env var must never 500
 * every page. Deliberately not mirrored from `lib/auth/server.ts`, whose
 * baseURL has its own BETTER_AUTH_URL-first chain and a localhost default.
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
      new URL(value);
    } catch {
      continue;
    }
    return value.replace(/\/+$/, "");
  }
  return DEFAULT_SITE_URL;
}

export function absoluteUrl(path = "/"): string {
  return `${siteUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}
