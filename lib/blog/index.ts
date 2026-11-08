import { allPosts } from "content-collections";

import type { BlogPost } from "./types";

export type { BlogPost } from "./types";

/**
 * Runtime-agnostic accessors over the generated MDX collection. No
 * getCloudflareContext, no bindings: an empty content directory just means
 * an empty list, and every consumer must render that state without crashing.
 */
function publishedPosts(): BlogPost[] {
  return (allPosts ?? [])
    .filter((post) => !post.draft)
    .sort(
      (a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug),
    );
}

/** All published posts, newest first. */
export function getAllPosts(): BlogPost[] {
  return publishedPosts();
}

export function getPost(slug: string): BlogPost | null {
  return publishedPosts().find((post) => post.slug === slug) ?? null;
}

/** Tags with post counts, most used first. */
export function getAllTags(): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const post of publishedPosts()) {
    for (const tag of post.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** "November 8, 2026", fixed to UTC so server and client agree. */
export function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function tagLabel(tag: string): string {
  return tag.replace(/-/g, " ");
}
