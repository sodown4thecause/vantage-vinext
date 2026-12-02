import { getAllPosts } from "@/lib/blog";
import { absoluteUrl } from "@/lib/site";

/**
 * Sitemap for the public surface only: home, blog, pricing and published
 * posts. /sign-in is deliberately absent (it is noindex), and private or
 * API paths never appear. lastmod is the post date (W3C `YYYY-MM-DD`).
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  const posts = getAllPosts();

  const urls = [
    { loc: absoluteUrl("/") },
    ...(posts[0]
      ? [{ loc: absoluteUrl("/blog"), lastmod: posts[0].date }]
      : [{ loc: absoluteUrl("/blog") }]),
    { loc: absoluteUrl("/pricing") },
    ...posts.map((post) => ({
      loc: absoluteUrl(`/blog/${post.slug}`),
      lastmod: post.date,
    })),
  ];

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map(
      (url) =>
        `<url><loc>${url.loc}</loc>${
          "lastmod" in url ? `<lastmod>${url.lastmod}</lastmod>` : ""
        }</url>`,
    ),
    "</urlset>",
    "",
  ].join("\n");

  return new Response(xml, {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
