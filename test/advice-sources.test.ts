import { describe, expect, it } from "vitest";

import { ALL_DOMAINS, domainsForTiers, ownerOf, sourceFor } from "../lib/advice/sources";
import { TOPICS, topicFor } from "../lib/advice/topics";

describe("source allow-list", () => {
  it("gives a tier, registrable domain and owner to listed hosts and their subdomains", () => {
    expect(sourceFor("https://developers.google.com/search/docs")).toMatchObject({ domain: "google.com", tier: 1 });
    expect(sourceFor("https://blog.google/products/search/x")).toMatchObject({ domain: "blog.google", tier: 1 });
    expect(sourceFor("https://arxiv.org/abs/2401.00001")).toMatchObject({ domain: "arxiv.org", tier: 2 });
    expect(sourceFor("https://blog.ahrefs.com/x")).toMatchObject({ domain: "ahrefs.com", tier: 3 });
    expect(sourceFor("https://www.searchenginejournal.com/x")).toMatchObject({ tier: 4 });
    expect(ownerOf("google.com")).toBe(ownerOf("blog.google"));
    expect(ownerOf("redditinc.com")).toBe(ownerOf("reddithelp.com"));
  });

  it.each([
    "https://evil-ahrefs.com/x",
    "https://ahrefs.com.evil.io/x",
    "https://evil.io/ahrefs.com",
    "https://evil.io/?u=https://ahrefs.com",
    "https://ahrefs.com@evil.io/x",
    "https://user:pass@ahrefs.com/x",
    "https://ahrefs.com:8443/x",
    "http://ahrefs.com/x",
    "javascript:alert(1)",
    "not a url",
    "https://google.com/search?q=x",
    "https://community.openai.com/t/x",
    "https://www.reddit.com/r/SEO/comments/abc",
    "https://www.linkedin.com/posts/x",
    "https://news.ycombinator.com/item?id=1",
    "https://moz.com/community/q/topic/1",
    "https://ahrefs.com/report.pdf",
  ])("ignores %s", (url) => {
    expect(sourceFor(url)).toBeNull();
  });

  it("accepts only the Hacker News rule pages and reads arXiv abstracts, not PDFs", () => {
    expect(sourceFor("https://news.ycombinator.com/newsguidelines.html")).toMatchObject({ tier: 1 });
    expect(sourceFor("https://arxiv.org/pdf/2401.00001v2.pdf")?.url).toBe("https://arxiv.org/abs/2401.00001v2");
    expect(sourceFor("https://ahrefs.com/blog/x?utm_source=a&id=2#top")?.url).toBe("https://ahrefs.com/blog/x?id=2");
  });

  it("lists search domains by tier", () => {
    expect(domainsForTiers([1])).toContain("developers.google.com");
    expect(domainsForTiers([1])).not.toContain("ahrefs.com");
    expect(ALL_DOMAINS.length).toBe(domainsForTiers([1, 2, 3, 4]).length);
    expect(ALL_DOMAINS.some((domain) => domain.includes("linkedin"))).toBe(false);
  });
});

describe("topics", () => {
  it("is a closed list of about forty answerable yes/no questions", () => {
    expect(TOPICS.length).toBeGreaterThanOrEqual(36);
    expect(TOPICS.length).toBeLessThanOrEqual(45);
    expect(new Set(TOPICS.map((topic) => topic.key)).size).toBe(TOPICS.length);
    for (const topic of TOPICS) {
      expect(topic.key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(topic.question, topic.key).toMatch(/^(Does|Do|Is|Are|Can|Should|Must)\b.*\?$/);
      expect([1, 2]).toContain(topic.queries.length);
      expect([30, 60, 90]).toContain(topic.reviewDays);
      expect(["seo", "geo", "listening", "replying", "content"]).toContain(topic.area);
    }
    expect(new Set(TOPICS.map((topic) => topic.area)).size).toBe(5);
    expect(topicFor("llms-txt-citations")).toMatchObject({ area: "geo", platformRule: true });
    expect(topicFor("nope")).toBeUndefined();
  });
});
