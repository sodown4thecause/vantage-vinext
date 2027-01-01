import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";

/** Where a stored thread lives, and what its URL says about it. Pure, and safe to ship to the browser. */

export const PLATFORMS = ["reddit", "x", "hn", "linkedin", "github", "devto", "stackoverflow", "other"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_LABELS: Record<Platform, string> = {
  reddit: "Reddit", x: "X", hn: "Hacker News", linkedin: "LinkedIn", github: "GitHub",
  devto: "dev.to", stackoverflow: "Stack Overflow", other: "Forum",
};

/**
 * Whole-host patterns, anchored at both ends so lookalikes stay "other".
 * The inbox query runs the same strings in Postgres, so keep them valid in both.
 */
export const PLATFORM_HOSTS: Record<Exclude<Platform, "other">, string> = {
  reddit: "^((www|old|new|np|sh)\\.)?reddit\\.com$",
  x: "^((www|mobile)\\.)?(x|twitter)\\.com$",
  hn: "^news\\.ycombinator\\.com$",
  linkedin: "^((www|[a-z][a-z])\\.)?linkedin\\.com$",
  github: "^(www\\.)?github\\.com$",
  devto: "^(www\\.)?dev\\.to$",
  stackoverflow: "^(www\\.)?stackoverflow\\.com$",
};

const MATCHERS = Object.entries(PLATFORM_HOSTS).map(([platform, pattern]) => [platform as Platform, new RegExp(pattern)] as const);

const platformOfHost = (host: string): Platform => MATCHERS.find(([, matcher]) => matcher.test(host))?.[0] ?? "other";

export function platformOf(raw: string): Platform {
  const url = parseSafeHttpUrl(raw);
  return url ? platformOfHost(url.hostname) : "other";
}

export type GitHubKind = "issue" | "discussion" | "pull request";

export type PostDetails = {
  platform: Platform;
  host: string | null;
  /** X handle from the path. */
  handle: string | null;
  subreddit: string | null;
  /** Hacker News item or Stack Overflow question number. */
  itemId: string | null;
  /** dev.to user from the path. */
  user: string | null;
  /** GitHub owner/repo, or the organisation for organisation discussions. */
  repo: string | null;
  kind: GitHubKind | null;
  number: string | null;
  /** LinkedIn author slug from a post or profile path. */
  slug: string | null;
};

const GITHUB_KINDS: Record<string, GitHubKind> = { issues: "issue", discussions: "discussion", pull: "pull request" };
export const DEVTO_SECTIONS = new Set(["t", "search", "tags", "top", "latest", "api"]);

function decode(part: string): string {
  try { return decodeURIComponent(part); } catch { return part; }
}

const digits = (value: string | null | undefined): string | null => (value && /^\d+$/.test(value) ? value : null);

export function postDetails(raw: string): PostDetails {
  const url = parseSafeHttpUrl(raw);
  const details: PostDetails = {
    platform: url ? platformOfHost(url.hostname) : "other", host: url?.hostname.replace(/^www\./, "") ?? null,
    handle: null, subreddit: null, itemId: null, user: null, repo: null, kind: null, number: null, slug: null,
  };
  if (!url) return details;
  const [first, second, third, fourth] = url.pathname.split("/").filter(Boolean).map(decode);
  switch (details.platform) {
    case "x":
      if (second === "status" && first && first !== "i" && /^\w{1,15}$/.test(first)) details.handle = first;
      break;
    case "reddit":
      if (first === "r" && second && /^\w{2,21}$/.test(second)) details.subreddit = second;
      break;
    case "hn":
      details.itemId = digits(url.searchParams.get("id"));
      break;
    case "stackoverflow":
      if (first === "questions" || first === "q") details.itemId = digits(second);
      break;
    case "devto":
      if (first && second && !DEVTO_SECTIONS.has(first)) details.user = first;
      break;
    case "github":
      if (first === "orgs" && second && third === "discussions") {
        Object.assign(details, { repo: second, kind: "discussion", number: digits(fourth) });
      } else if (first && second) {
        const kind = third && digits(fourth) ? GITHUB_KINDS[third] ?? null : null;
        Object.assign(details, { repo: `${first}/${second}`, kind, number: kind ? fourth : null });
      }
      break;
    case "linkedin":
      if (first === "posts" && second?.includes("_")) details.slug = second.slice(0, second.indexOf("_")) || null;
      else if (first === "in") details.slug = second ?? null;
      break;
  }
  return details;
}
