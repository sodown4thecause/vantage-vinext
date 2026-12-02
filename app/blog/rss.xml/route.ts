import { getAllPosts } from "@/lib/blog";
import { SITE_NAME, absoluteUrl } from "@/lib/site";

/** Ported from the OpenNext baseline's /blog/rss.xml so feed URLs survive cutover. */

function xml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cdata(text: string): string {
  return `<![CDATA[${text.replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;
}

function rfc822(date: string): string {
  return new Date(`${date}T00:00:00Z`).toUTCString();
}

export function GET(): Response {
  const posts = getAllPosts();
  const items = posts
    .map((post) => {
      // post.slug is untrusted frontmatter: encode it as a path segment
      // before the XML escaping so a "?" or space cannot rewrite the URL.
      const url = absoluteUrl(`/blog/${encodeURIComponent(post.slug)}`);
      return [
        "    <item>",
        `      <title>${xml(post.title)}</title>`,
        `      <link>${xml(url)}</link>`,
        `      <guid isPermaLink="true">${xml(url)}</guid>`,
        `      <pubDate>${rfc822(post.date)}</pubDate>`,
        `      <dc:creator>${xml(post.author)}</dc:creator>`,
        ...post.tags.map((tag) => `      <category>${xml(tag)}</category>`),
        `      <description>${xml(post.description)}</description>`,
        `      <content:encoded>${cdata(post.html)}</content:encoded>`,
        "    </item>",
      ].join("\n");
    })
    .join("\n");

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${xml(`${SITE_NAME} blog`)}</title>
    <link>${xml(absoluteUrl("/blog"))}</link>
    <atom:link href="${xml(absoluteUrl("/blog/rss.xml"))}" rel="self" type="application/rss+xml" />
    <description>Notes from building ContextForDev in public: where developers ask for help, how to read buying intent, and what we learn from our own first campaign.</description>
    <language>en</language>${
      posts[0] ? `\n    <lastBuildDate>${rfc822(posts[0].date)}</lastBuildDate>` : ""
    }
${items}
  </channel>
</rss>
`;

  return new Response(body, {
    headers: {
      "content-type": "application/rss+xml; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
