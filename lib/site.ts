/**
 * Public identity of the hosted service: one place for the name and the
 * absolute origin used by robots.txt, sitemap.xml, RSS and llms.txt.
 * "Vantage" is the internal repo name and never appears on public routes.
 */
export const SITE_NAME = "ContextForDev";

/**
 * Absolute origin for canonical URLs, sitemaps and feeds. Mirrors
 * `lib/auth/server.ts`: NEXT_PUBLIC_APP_URL wins, and the hosted origin is
 * the honest default for a public metadata surface.
 */
export function siteUrl(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://contextfor.dev"
  ).replace(/\/+$/, "");
}

export function absoluteUrl(path = "/"): string {
  return `${siteUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}
