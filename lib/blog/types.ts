/** One published-ready blog post, compiled from content/blog/<slug>.mdx. */
export type BlogPost = {
  slug: string;
  title: string;
  description: string;
  /** YYYY-MM-DD */
  date: string;
  author: string;
  tags: string[];
  draft: boolean;
  /** Static HTML rendered from MDX at content-build time. */
  html: string;
  readingMinutes: number;
};
