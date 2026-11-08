/**
 * Ambient types for the module that @content-collections/vite generates into
 * .content-collections/generated and aliases as "content-collections".
 * Declared here so `tsc --noEmit` passes on a fresh checkout (CI typechecks
 * before the first dev/build run generates the real module).
 */
declare module "content-collections" {
  import type { BlogPost } from "../lib/blog/types";

  export const allPosts: BlogPost[];
}
