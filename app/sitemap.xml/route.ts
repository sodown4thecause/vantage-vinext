import { getAllPosts } from "@/lib/blog";
import { absoluteUrl, isProductionSite } from "@/lib/site";

/** Env origins and MDX frontmatter are untrusted: every text node is escaped. */
function xml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Sitemap for the public surface only: home, blog, pricing and published
 * posts. /sign-in is deliberately absent (it is noindex), and private or
 * API paths never appear. lastmod is the post date (W3C `YYYY-MM-DD`).
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  if (!isProductionSite()) {
    const body = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      "</urlset>",
      "",
    ].join("\n");
    return new Response(body, {
      headers: {
        "content-type": "application/xml; charset=utf-8",
        "cache-control": "no-store",
        "x-robots-tag": "noindex, nofollow",
      },
    });
  }

  const posts = getAllPosts();

  const urls: { loc: string; lastmod?: string }[] = [
    { loc: absoluteUrl("/") },
    ...(posts[0]
      ? [{ loc: absoluteUrl("/blog"), lastmod: posts[0].date }]
      : [{ loc: absoluteUrl("/blog") }]),
    { loc: absoluteUrl("/pricing") },
    ...posts.map((post) => ({
      // post.slug is untrusted frontmatter: encode it as a path segment
      // before the XML escaping so a "?" or space cannot rewrite the loc.
      loc: absoluteUrl(`/blog/${encodeURIComponent(post.slug)}`),
      lastmod: post.date,
    })),
  ];

  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map(
      (url) =>
        `<url><loc>${xml(url.loc)}</loc>${
          url.lastmod ? `<lastmod>${xml(url.lastmod)}</lastmod>` : ""
        }</url>`,
    ),
    "</urlset>",
    "",
  ].join("\n");

  return new Response(body, {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
