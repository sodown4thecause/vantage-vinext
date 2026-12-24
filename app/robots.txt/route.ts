import { absoluteUrl, isProductionSite } from "@/lib/site";

/**
 * Candidate-private surfaces: API routes, the authenticated console and the
 * legacy auth redirect. /sign-in stays crawlable on purpose — its noindex
 * metadata only works if crawlers can fetch the page.
 */
const PRIVATE_PATHS = ["/api/", "/workspace", "/auth/"];

/**
 * Answer engines named explicitly so marketing pages, blog and pricing stay
 * citable even if a default policy changes (same list as the OpenNext
 * baseline's lib/seo.ts).
 */
const AI_CRAWLERS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot-Extended",
];

/** robots.txt: one policy for everyone, one for named answer engines. */
export function GET(): Response {
  if (!isProductionSite()) {
    return new Response(["User-agent: *", "Disallow: /", ""].join("\n"), {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-robots-tag": "noindex, nofollow",
      },
    });
  }

  const rules = [
    "User-agent: *",
    ...PRIVATE_PATHS.map((path) => `Disallow: ${path}`),
    "Allow: /",
    "",
    ...AI_CRAWLERS.flatMap((agent) => [
      `User-agent: ${agent}`,
      ...PRIVATE_PATHS.map((path) => `Disallow: ${path}`),
      "Allow: /",
      "",
    ]),
    `Sitemap: ${absoluteUrl("/sitemap.xml")}`,
    "",
  ].join("\n");

  return new Response(rules, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
