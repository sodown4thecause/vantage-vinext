import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { buildPostSpec, type PostSource } from "@/lib/inbox/spec";
import { workspaceCatalog } from "@/lib/ui/catalog";
import { parsePostSpec } from "@/lib/ui/post-catalog";
import { PostCard } from "@/lib/ui/post-registry";

const post = (url: string, extra: Partial<PostSource> = {}): PostSource => ({
  url, title: "Need first users", excerpt: "How did you find yours?", postedAt: "2026-12-03T23:30:00.000Z",
  sample: false, provider: "anyapi", ...extra,
});

const render = (spec: unknown) => renderToStaticMarkup(createElement(PostCard, { spec }));
const html = (url: string, extra: Partial<PostSource> = {}) => render(buildPostSpec(post(url, extra)));

const CASES = [
  ["https://x.com/dev/status/1", "XPost", "View on X", "@dev"],
  ["https://www.reddit.com/r/SaaS/comments/a1/t/", "RedditPost", "View on Reddit", "r/SaaS"],
  ["https://news.ycombinator.com/item?id=9", "HnItem", "View on Hacker News", "news.ycombinator.com"],
  ["https://www.linkedin.com/posts/jane-doe_hi-activity-1-ab", "LinkedInPost", "View on LinkedIn", "jane-doe"],
  ["https://github.com/acme/tool/issues/4", "GitHubThread", "View on GitHub", "acme/tool"],
  ["https://dev.to/jane/post", "DevtoArticle", "View on dev.to", "jane"],
  ["https://stackoverflow.com/questions/12/how", "ForumPost", "View on Stack Overflow", "Stack Overflow"],
  ["https://community.openai.com/t/x/1", "ForumPost", "View original", "community.openai.com"],
] as const;

describe("post cards", () => {
  it.each(CASES)("%s renders as %s", (url, type, linkText, detail) => {
    const spec = buildPostSpec(post(url));
    expect(spec.elements.post!.type).toBe(type);
    expect(parsePostSpec(spec)).not.toBeNull();
    const markup = render(spec);
    expect(markup).toContain(linkText);
    expect(markup).toContain(detail);
    expect(markup).toContain(`href="${url.replace(/&/g, "&amp;")}"`);
    expect(markup).toContain('rel="noreferrer noopener"');
    expect(markup).toContain("3 Dec 2026");
    // Only what we hold: no invented metrics, ticks, images or clock times.
    expect(markup.replace(/href="[^"]*"/g, "")).not.toMatch(/likes?\b|repl(y|ies)\b|votes?\b|points?\b|comments?\b|reposts?|verified|ago\b|23:30|<img/i);
  });

  it.each(CASES)("%s cannot be emitted by the chat model", (url) => {
    expect(workspaceCatalog.validate(buildPostSpec(post(url))).success).toBe(false);
  });

  it("refuses invented metrics and unsafe links in a spec", () => {
    const spec = buildPostSpec(post("https://x.com/dev/status/1"));
    const element = spec.elements.post!;
    const withProps = (props: Record<string, unknown>) =>
      ({ root: "post", elements: { post: { ...element, props: { ...element.props, ...props } } } });
    expect(parsePostSpec(withProps({ likes: 900 }))).toBeNull();
    expect(parsePostSpec(withProps({ url: "javascript:alert(1)" }))).toBeNull();
    expect(parsePostSpec(withProps({ title: { $state: "/secret" } }))).toBeNull();
    expect(render(withProps({ likes: 900 }))).toContain('role="alert"');
  });

  it("shows untrusted text as plain text and never links javascript:", () => {
    const markup = html("javascript:alert(1)", {
      title: "<script>alert(1)</script>", excerpt: '<img src=x onerror="alert(1)"> [x](javascript:alert(1))',
    });
    expect(markup).not.toContain("<script>");
    expect(markup).not.toContain("<img");
    expect(markup).not.toContain('href="javascript:');
    expect(markup).toContain("&lt;script&gt;");
  });

  it("wraps long words and lets the text pick its direction", () => {
    const markup = html("https://x.com/dev/status/1", { excerpt: "مرحبا 👋 " + "a".repeat(400) });
    expect(markup).toContain('dir="auto"');
    expect(markup).toContain("[overflow-wrap:anywhere]");
    expect(markup).toContain("مرحبا 👋");
  });

  it("uses a neutral author placeholder and does not invent a name", () => {
    const markup = html("https://www.linkedin.com/feed/update/urn:li:activity:1");
    expect(markup).toContain("Author not stored");
    expect(markup).toContain('data-avatar="placeholder"');
  });

  it("marks excerpts and samples", () => {
    expect(html("https://x.com/dev/status/1")).not.toContain("Excerpt");
    expect(html("https://x.com/dev/status/1", { provider: "firecrawl_search" })).toContain("Excerpt");
    expect(html("https://x.com/dev/status/1", { excerpt: "a".repeat(500) })).toContain("Excerpt");
    expect(html("https://x.com/dev/status/1", { sample: true })).toContain(">Sample<");
    expect(html("https://x.com/dev/status/1")).not.toContain("Sample");
  });

  it("hides GitHub state and omits a missing date", () => {
    const markup = html("https://github.com/acme/tool/pull/4", { postedAt: null });
    expect(markup).toContain("Pull request");
    expect(markup).not.toMatch(/\b(open|closed|merged)\b(?![^<]*original)/i);
    expect(markup).not.toContain("Posted");
  });
});
