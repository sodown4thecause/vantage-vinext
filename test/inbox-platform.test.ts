import { describe, expect, it } from "vitest";

import { platformOf, postDetails } from "@/lib/inbox/platform";

describe("platform from the URL host", () => {
  it.each([
    ["https://www.reddit.com/comments/abc1/", "reddit"],
    ["https://old.reddit.com/r/SaaS/comments/abc1/x/", "reddit"],
    ["https://x.com/dev/status/1", "x"],
    ["https://twitter.com/dev/status/1", "x"],
    ["https://m.twitter.com/dev/status/1", "x"],
    ["https://m.reddit.com/r/a/comments/abc1/", "reddit"],
    ["https://news.ycombinator.com/item?id=9", "hn"],
    ["https://www.linkedin.com/posts/jane-doe_hi-activity-1-ab", "linkedin"],
    ["https://uk.linkedin.com/posts/jane-doe_hi-activity-1-ab", "linkedin"],
    ["https://github.com/acme/tool/issues/4", "github"],
    ["https://dev.to/jane/post-1a2b", "devto"],
    ["https://stackoverflow.com/questions/12/how", "stackoverflow"],
    ["https://community.openai.com/t/x/1", "other"],
  ])("%s is %s", (url, platform) => {
    expect(platformOf(url)).toBe(platform);
  });

  it.each([
    "https://evil-reddit.com/comments/abc1/",
    "https://reddit.com.evil.com/comments/abc1/",
    "https://x.com.evil.com/dev/status/1",
    "https://fax.com/dev/status/1",
    "https://reddit.com@evil.com/r/a",
    "https://evil.com/?u=https://github.com/a/b",
    "https://notlinkedin.com/posts/a_b",
    "https://dev.to.evil.io/a/b",
    "javascript:alert(1)//reddit.com",
    "not a url",
  ])("%s is not a known platform", (url) => {
    expect(platformOf(url)).toBe("other");
  });
});

describe("details come only from the URL", () => {
  it("reads the X handle, subreddit, HN item and Stack Overflow question", () => {
    expect(postDetails("https://x.com/dev_1/status/99").handle).toBe("dev_1");
    expect(postDetails("https://x.com/i/status/99").handle).toBeNull();
    expect(postDetails("https://www.reddit.com/r/SaaS/comments/abc1/t/").subreddit).toBe("SaaS");
    expect(postDetails("https://www.reddit.com/comments/abc1/").subreddit).toBeNull();
    expect(postDetails("https://news.ycombinator.com/item?id=42")).toMatchObject({
      itemId: "42", host: "news.ycombinator.com",
    });
    expect(postDetails("https://stackoverflow.com/questions/12/how").itemId).toBe("12");
  });

  it("reads dev.to, GitHub and LinkedIn parts", () => {
    expect(postDetails("https://dev.to/jane/post-1a2b").user).toBe("jane");
    expect(postDetails("https://dev.to/t/webdev").user).toBeNull();
    expect(postDetails("https://github.com/acme/tool/issues/4")).toMatchObject({ repo: "acme/tool", kind: "issue", number: "4" });
    expect(postDetails("https://github.com/acme/tool/discussions/5")).toMatchObject({ kind: "discussion", number: "5" });
    expect(postDetails("https://github.com/acme/tool/pull/6")).toMatchObject({ kind: "pull request", number: "6" });
    expect(postDetails("https://github.com/orgs/acme/discussions/7")).toMatchObject({ repo: "acme", kind: "discussion", number: "7" });
    expect(postDetails("https://github.com/acme/tool")).toMatchObject({ repo: "acme/tool", kind: null, number: null });
    expect(postDetails("https://www.linkedin.com/posts/jane-doe_first-users-activity-1-ab").slug).toBe("jane-doe");
    expect(postDetails("https://www.linkedin.com/pulse/first-users-jane-doe").slug).toBeNull();
    expect(postDetails("https://www.linkedin.com/feed/update/urn:li:activity:1").slug).toBeNull();
  });
});
