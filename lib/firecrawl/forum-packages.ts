/**
 * Firecrawl `includeDomains` forum packages (issue #10).
 *
 * Dev forums, AI forums and subreddits are all searched through Firecrawl web
 * search, site-scoped per package. Reddit coverage is domain-scoped
 * (`includeDomains: ["reddit.com"]`); individual subreddits are query
 * qualifiers so r/LocalLLaMA and the GTM tracked-subreddit list stay inside
 * the same metered search lane.
 */

export type ForumPackage = {
  id: string;
  label: string;
  /** Site scope for `POST /v2/search` (mutually exclusive with excludeDomains upstream). */
  includeDomains: string[];
  /**
   * Subreddits to sweep one search at a time via a `site:reddit.com/r/<name>`
   * query qualifier. Only meaningful for packages scoped to reddit.com.
   */
  subreddits?: string[];
};

/** Issue #10 dev forums: Hacker News, Stack Overflow, GitHub, Dev Community. */
export const DEV_FORUM_PACKAGE: ForumPackage = {
  id: "dev-forums",
  label: "Developer forums",
  includeDomains: ["news.ycombinator.com", "stackoverflow.com", "github.com", "dev.to"],
};

/** Default AI subreddits swept through the AI forums package; configurable per workspace later. */
export const AI_SUBREDDITS = ["LocalLLaMA", "MachineLearning", "artificial", "OpenAI", "ChatGPT"] as const;

/** Issue #10 AI forums: OpenAI community, Hugging Face, LMArena + AI subreddits via reddit.com. */
export const AI_FORUM_PACKAGE: ForumPackage = {
  id: "ai-forums",
  label: "AI forums and AI subreddits",
  includeDomains: ["community.openai.com", "huggingface.co", "lmarena.ai", "reddit.com"],
  subreddits: [...AI_SUBREDDITS],
};

/**
 * Issue #10 GTM subreddit sweep. The tracked subreddit list comes from the
 * profile/onboarding agent (`UrlOnboardingAgent` proposed sources), so this is
 * a factory, not a constant. Domain scope is always reddit.com.
 */
export function gtmSubredditPackage(subreddits: string[]): ForumPackage {
  const tracked = [...new Set(subreddits.map(name => name.trim().replace(/^\/?r\//i, "").replace(/\/+$/, ""))
    .filter(name => /^[A-Za-z0-9_]{2,21}$/.test(name)))];
  if (!tracked.length) throw new Error("GTM subreddit sweep needs at least one valid tracked subreddit");
  return { id: "gtm-subreddits", label: "GTM tracked subreddits", includeDomains: ["reddit.com"], subreddits: tracked };
}

/** Prioritized developer subreddits for fresh Client Zero discovery sweeps. */
export const CLIENT_ZERO_DEVELOPER_SUBREDDITS = [
  "nextjs",
  "webdev",
  "devops",
  "LocalLLaMA",
  "selfhosted",
  "CloudFlare",
  "vibecoding",
  "AI_Agents",
] as const;

/** Opt-in developer subreddit package; kept outside DEFAULT_FORUM_PACKAGES. */
export const CLIENT_ZERO_SUBREDDIT_PACKAGE: ForumPackage = {
  id: "client-zero-dev-subreddits",
  label: "Client Zero prioritized developer subreddits",
  includeDomains: ["reddit.com"],
  subreddits: [...CLIENT_ZERO_DEVELOPER_SUBREDDITS],
};

/** Packages swept by default when a source does not narrow the set. */
export const DEFAULT_FORUM_PACKAGES: ForumPackage[] = [DEV_FORUM_PACKAGE, AI_FORUM_PACKAGE];

export const FORUM_PACKAGES_BY_ID: Record<string, ForumPackage> = Object.fromEntries(
  DEFAULT_FORUM_PACKAGES.map(pack => [pack.id, pack]),
);
