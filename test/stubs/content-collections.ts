import type { BlogPost } from "@/lib/blog/types";

/**
 * Default test double for the generated "content-collections" module:
 * an empty collection, i.e. a repo with zero MDX posts. Tests that need
 * posts override it with vi.mock("content-collections", ...).
 */
export const allPosts: BlogPost[] = [];
