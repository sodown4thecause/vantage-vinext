import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { BlogPost } from "@/lib/blog/types";

const older: BlogPost = {
  slug: "older-post",
  title: "Older post",
  description: "The older story.",
  date: "2026-11-01",
  author: "Vantage",
  tags: ["client-zero"],
  draft: false,
  html: "<p>Older body</p>",
  readingMinutes: 2,
};

const newer: BlogPost = {
  slug: "client-zero",
  title: "How we used the site to find our first users",
  description: "The client-zero story.",
  date: "2026-11-08",
  author: "Vantage",
  tags: ["client-zero", "building-in-public"],
  draft: false,
  html: "<h2>Where we looked</h2><p>Real numbers later.</p>",
  readingMinutes: 3,
};

const draft: BlogPost = {
  slug: "secret-draft",
  title: "Unfinished draft",
  description: "Not ready.",
  date: "2026-11-09",
  author: "Vantage",
  tags: ["drafts"],
  draft: true,
  html: "<p>Draft body</p>",
  readingMinutes: 1,
};

vi.mock("content-collections", () => ({
  allPosts: [older, newer, draft],
}));

beforeEach(() => {
  vi.resetModules();
});

async function loadBlog() {
  return await import("@/lib/blog");
}

describe("blog collection with posts", () => {
  it("lists published posts newest first and hides drafts", async () => {
    const { getAllPosts, getPost } = await loadBlog();
    expect(getAllPosts().map((p) => p.slug)).toEqual(["client-zero", "older-post"]);
    expect(getPost("secret-draft")).toBeNull();
    expect(getPost("client-zero")?.title).toBe(newer.title);
  });

  it("counts tags across published posts only", async () => {
    const { getAllTags } = await loadBlog();
    expect(getAllTags()).toEqual([
      { tag: "client-zero", count: 2 },
      { tag: "building-in-public", count: 1 },
    ]);
  });

  it("renders the index with linked posts and no empty state", async () => {
    const { default: BlogIndex } = await import("@/app/blog/page");
    const html = renderToStaticMarkup(createElement(BlogIndex));
    expect(html).toContain('href="/blog/client-zero"');
    expect(html).toContain('href="/blog/older-post"');
    expect(html).not.toContain("No posts yet");
    expect(html).not.toContain("Unfinished draft");
    // Newest post appears first in the list.
    expect(html.indexOf("client-zero")).toBeLessThan(html.indexOf("older-post"));
  });

  it("renders a post page with its compiled MDX html", async () => {
    const { default: BlogPostPage } = await import("@/app/blog/[slug]/page");
    const element = await BlogPostPage({
      params: Promise.resolve({ slug: "client-zero" }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain("How we used the site to find our first users");
    expect(html).toContain("<h2>Where we looked</h2>");
    expect(html).toContain("November 8, 2026");
    expect(html).toContain('href="/blog"');
  });

  it("returns static params and metadata for published posts only", async () => {
    const { generateStaticParams, generateMetadata } = await import(
      "@/app/blog/[slug]/page"
    );
    expect(generateStaticParams()).toEqual([
      { slug: "client-zero" },
      { slug: "older-post" },
    ]);
    const metadata = await generateMetadata({
      params: Promise.resolve({ slug: "client-zero" }),
    });
    expect(metadata.title).toBe(newer.title);
  });

  it("calls notFound for unknown slugs and drafts", async () => {
    const { default: BlogPostPage } = await import("@/app/blog/[slug]/page");
    await expect(
      BlogPostPage({ params: Promise.resolve({ slug: "no-such-post" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(
      BlogPostPage({ params: Promise.resolve({ slug: "secret-draft" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
