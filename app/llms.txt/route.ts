import { getAllPosts } from "@/lib/blog";
import { SITE_NAME, absoluteUrl } from "@/lib/site";

/**
 * Frontmatter is untrusted. A title carrying backslashes or brackets would
 * terminate the Markdown link early, and a newline in title or description
 * would split one note entry across lines, so answer engines would lose the
 * link. Backslashes double first so the escapes added next survive.
 */
function mdLinkText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/[\[\]]/g, "\\$&")
    .replace(/\r?\n/g, " ");
}

/** Description is plain text: only newlines need flattening. */
function mdPlainText(text: string): string {
  return text.replace(/\r?\n/g, " ");
}

/**
 * llms.txt (https://llmstxt.org): a plain summary of the site for language
 * models and answer engines. Same shape as the OpenNext baseline, with copy
 * pinned to what this candidate actually serves — every link below resolves,
 * and the free-pilot facts match docs/cutover.md.
 */
export function GET(): Response {
  const posts = getAllPosts();
  const lines = [
    `# ${SITE_NAME}`,
    "",
    "> Find developer conversations worth joining. Inspect the original evidence before you decide whether to reply.",
    "",
    "Key facts:",
    "- Reads explicitly permitted public developer forums and X for people asking for what you build.",
    "- Each conversation is scored for fit, intent, evidence, momentum and timing.",
    "- It never posts, replies or sends messages for anyone; a human reviews every draft and sends it.",
    "- Free pilot, invite-only: checkout is disabled and there are no paid plans during the pilot.",
    "",
    "## Product",
    "",
    `- [Home](${absoluteUrl("/")}): what ${SITE_NAME} does, with a worked example`,
    `- [Sign in](${absoluteUrl("/sign-in")}): passwordless six-digit email code`,
    `- [Pricing](${absoluteUrl("/pricing")}): free-pilot status`,
    "",
    "## Notes",
    "",
    ...posts.map(
      (post) =>
        `- [${mdLinkText(post.title)}](${absoluteUrl(`/blog/${post.slug}`)}): ${mdPlainText(post.description)}`,
    ),
    "",
    "## Resources",
    "",
    `- [Blog RSS feed](${absoluteUrl("/blog/rss.xml")})`,
    "",
  ];
  return new Response(lines.join("\n"), {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
