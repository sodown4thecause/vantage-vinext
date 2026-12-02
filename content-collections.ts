import { defineCollection, defineConfig } from "@content-collections/core";
import { compileMDX } from "@content-collections/mdx";
import { z } from "zod";

import { renderMdxCodeToHtml } from "./lib/blog/render-mdx";

/**
 * In-repo MDX blog content (Liam, 7 Nov — replaces Sanity; no external CMS,
 * no env vars). Wired through @content-collections/vite in vite.config.ts.
 *
 * MDX is compiled and rendered to static HTML here, at content-build time in
 * Node. Request-time code only ever sees plain data + an HTML string, so blog
 * pages stay runtime-agnostic and never hit workerd's eval restrictions.
 * An empty content/blog directory simply yields `allPosts = []`.
 */
const posts = defineCollection({
  name: "posts",
  directory: "content/blog",
  include: "**/*.mdx",
  schema: z.object({
    title: z.string(),
    description: z.string(),
    /** YYYY-MM-DD */
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    author: z.string().default("ContextForDev"),
    tags: z.array(z.string()).default([]),
    /** Drafts stay in the repo but are not listed or rendered. */
    draft: z.boolean().default(false),
    content: z.string(),
  }),
  transform: async (document, context) => {
    const code = await compileMDX(context, document);
    const html = renderMdxCodeToHtml(code);
    const words = document.content.split(/\s+/).filter(Boolean).length;
    return {
      ...document,
      slug: document._meta.path,
      html,
      readingMinutes: Math.max(1, Math.round(words / 200)),
    };
  },
});

export default defineConfig({ content: [posts] });
