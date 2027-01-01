import { postDetails } from "@/lib/inbox/platform";

/** Builds the post card spec on the server, from stored fields and the URL only. */

export type PostSource = {
  url: string;
  title: string;
  excerpt: string;
  postedAt: string | null;
  sample: boolean;
  /** The collector's provider, which says whether the text is a search snippet. */
  provider: string;
};

export type Spec = {
  root: "post";
  elements: { post: { type: string; props: Record<string, unknown>; children: string[] } };
};

/** Scans keep at most this many characters (lib/jobs/queue.ts). */
const STORED_EXCERPT = 500;
const SNIPPET_PROVIDERS = new Set(["firecrawl_search", "tinyfish"]);

export function buildPostSpec(post: PostSource): Spec {
  const details = postDetails(post.url);
  const body = post.excerpt.trim();
  const title = post.title.trim();
  const common = {
    url: /^https?:\/\//.test(post.url) ? post.url : null,
    title,
    body: body && body !== title ? body : null,
    postedAt: post.postedAt,
    excerpt: body.length >= STORED_EXCERPT || /(…|\.\.\.)$/.test(body) || SNIPPET_PROVIDERS.has(post.provider),
    sample: post.sample,
  };
  const card = (type: string, props: Record<string, unknown> = {}): Spec => ({
    root: "post",
    elements: { post: { type, props: { ...common, ...props }, children: [] } },
  });
  switch (details.platform) {
    case "x": return card("XPost", { handle: details.handle });
    case "reddit": return card("RedditPost", { subreddit: details.subreddit });
    case "hn": return card("HnItem", { domain: details.host });
    case "linkedin": return card("LinkedInPost", { authorSlug: details.slug });
    case "github": return card("GitHubThread", { repo: details.repo, kind: details.kind, number: details.number });
    case "devto": return card("DevtoArticle", { user: details.user });
    default: return card("ForumPost", {
      site: details.platform === "stackoverflow" ? "Stack Overflow" : null,
      host: details.host,
    });
  }
}
