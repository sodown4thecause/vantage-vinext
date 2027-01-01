/**
 * Rules for results found through search. LinkedIn is search-index only: its
 * pages are never fetched and no login is used (docs/onboarding-workspace.md).
 */

import { DEVTO_SECTIONS } from "@/lib/inbox/platform";

function parse(raw: string): { host: string; parts: string[] } | null {
  try {
    const url = new URL(raw);
    return { host: url.hostname.toLowerCase().replace(/\.$/, ""), parts: url.pathname.split("/").filter(Boolean) };
  } catch {
    return null;
  }
}

/** Broader than platform matching on purpose: a guard should block every LinkedIn host. */
export function isNeverFetchUrl(raw: string): boolean {
  const host = parse(raw)?.host ?? "";
  return host === "lnkd.in" || host === "linkedin.com" || host.endsWith(".linkedin.com");
}

/** A post or thread, not a profile, company, repository or tag page. Other sites pass. */
export function isThreadPage(raw: string): boolean {
  const url = parse(raw);
  if (!url) return false;
  const [first, second, third, fourth] = url.parts;
  if (/^(www\.)?github\.com$/.test(url.host)) {
    const kind = first === "orgs" ? third === "discussions" : /^(issues|discussions|pull)$/.test(third ?? "");
    return kind && /^\d+$/.test(fourth ?? "");
  }
  if (/^([a-z]{2}\.|www\.)?linkedin\.com$/.test(url.host)) {
    return (first === "posts" || first === "pulse") ? Boolean(second) : first === "feed" && second === "update" && Boolean(third);
  }
  if (/^(www\.)?dev\.to$/.test(url.host)) return Boolean(second) && !DEVTO_SECTIONS.has(first ?? "");
  return true;
}

/**
 * Search titles for LinkedIn carry the author's name, and authors are not
 * stored. Keeps the text before or after it.
 */
export function linkedInTitle(title: string): string {
  const bare = title
    .replace(/\s*[|\-–]\s*LinkedIn\s*$/i, "")
    .replace(/^.*?\son LinkedIn(:\s*|\s*$)/i, "");
  // "text | Name | 12 comments": drop the count first, so the name is last.
  const parts = bare.split(" | ").filter((part) => !/^\d+ comments?$/i.test(part.trim()));
  const text = (parts.length > 1 ? parts.slice(0, -1) : parts).join(" | ").trim();
  return !text || /['’]s Post$/i.test(text) ? "LinkedIn post" : text;
}
