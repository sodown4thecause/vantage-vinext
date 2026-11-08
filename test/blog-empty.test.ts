import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import BlogIndex from "@/app/blog/page";
import { generateStaticParams } from "@/app/blog/[slug]/page";
import { getAllPosts, getAllTags, getPost } from "@/lib/blog";

/**
 * Issue #5 spec requirement: with zero MDX posts the /blog routes must
 * render without crashing (both prior OpenNext spikes broke on this).
 * The "content-collections" alias resolves to an empty stub here, which is
 * exactly what the real generator emits for an empty content directory.
 */
describe("/blog with zero MDX posts", () => {
  it("exposes an empty, well-formed collection", () => {
    expect(getAllPosts()).toEqual([]);
    expect(getAllTags()).toEqual([]);
    expect(getPost("does-not-exist")).toBeNull();
  });

  it("renders the index with an empty state instead of crashing", () => {
    const html = renderToStaticMarkup(createElement(BlogIndex));
    expect(html).toContain("No posts yet");
    // No post list and no tag row in the empty state.
    expect(html).not.toContain("<ol");
    expect(html).not.toContain('aria-label="Tags"');
  });

  it("generates no static params for post pages", () => {
    expect(generateStaticParams()).toEqual([]);
  });
});
