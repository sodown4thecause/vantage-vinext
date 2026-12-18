import { describe, expect, it } from "vitest";

import type { CollectedConversation } from "@/lib/collectors/types";
import type { ProblemThreadInput } from "@/lib/queue/problem-groups";
import {
  MAX_POST_TEXT_CHARS,
  MAX_POST_TITLE_CHARS,
  filterPosts,
  filterProblemInputs,
  matchesBooleanQuery,
  tidyConversation,
  tidyPost,
} from "@/lib/queue/post-filter";

function conv(input: {
  url: string;
  title: string;
  text: string;
  postedAt?: string;
}): CollectedConversation {
  return {
    url: input.url,
    title: input.title,
    text: input.text,
    ...(input.postedAt ? { postedAt: input.postedAt } : {}),
    provenance: {
      provider: "firecrawl_search",
      sourceType: "web_search",
      mocked: false,
    },
  };
}

function problemInput(
  conversation: CollectedConversation,
  extra: Partial<ProblemThreadInput> = {},
): ProblemThreadInput {
  return {
    workspaceId: "workspace-a",
    conversation,
    resolution: "open",
    ...extra,
  };
}

describe("post filter tidy helpers", () => {
  it("trims and bounds titles and bodies while preserving every other field", () => {
    const longTitle = `  ${"T".repeat(MAX_POST_TITLE_CHARS + 120)}  `;
    const longText = `  ${"B".repeat(MAX_POST_TEXT_CHARS + 500)}  `;
    const post = {
      url: "https://reddit.com/r/test/comments/a1/x",
      title: longTitle,
      text: longText,
      externalId: "ext-1",
      extra: { keep: true },
    };

    const tidied = tidyPost(post);
    expect(tidied.title).toHaveLength(MAX_POST_TITLE_CHARS);
    expect(tidied.text).toHaveLength(MAX_POST_TEXT_CHARS);
    expect(tidied.title).not.toMatch(/^\s/);
    expect(tidied.text).not.toMatch(/\s$/);
    expect(tidied.externalId).toBe("ext-1");
    expect(tidied.extra).toEqual({ keep: true });
    expect(post.extra).toEqual({ keep: true });

    const bodyPost = tidyPost({
      url: "https://example.com/a",
      title: "  short  ",
      body: ` ${"C".repeat(MAX_POST_TEXT_CHARS + 10)} `,
    });
    expect(bodyPost.title).toBe("short");
    expect(bodyPost.body).toHaveLength(MAX_POST_TEXT_CHARS);

    const conversation = conv({
      url: "https://example.com/b",
      title: "  Conversation title  ",
      text: `  ${"D".repeat(MAX_POST_TEXT_CHARS + 10)}  `,
      postedAt: "2026-12-17T10:00:00.000Z",
    });
    const tidiedConversation = tidyConversation(conversation);
    expect(tidiedConversation.title).toBe("Conversation title");
    expect(tidiedConversation.text).toHaveLength(MAX_POST_TEXT_CHARS);
    expect(tidiedConversation.postedAt).toBe(conversation.postedAt);
    expect(tidiedConversation.provenance).toBe(conversation.provenance);
  });
});

describe("boolean query parser", () => {
  const text =
    "Stripe webhook signature validation returns HTTP 400 after rotating the endpoint secret on Node 18";

  it("supports AND, OR, NOT, parentheses and case-insensitive quoted phrases", () => {
    expect(matchesBooleanQuery('stripe AND "signature validation"', text)).toBe(true);
    expect(matchesBooleanQuery('"SIGNATURE VALIDATION" AND stripe', text)).toBe(true);
    expect(matchesBooleanQuery("stripe AND NOT python", text)).toBe(true);
    expect(matchesBooleanQuery("stripe AND python", text)).toBe(false);
    expect(matchesBooleanQuery("python OR stripe", text)).toBe(true);
    expect(matchesBooleanQuery("(python OR docker) AND stripe", text)).toBe(false);
    expect(matchesBooleanQuery("(stripe AND (secret OR python))", text)).toBe(true);
    expect(matchesBooleanQuery('"rotating the endpoint secret"', text)).toBe(true);
    expect(matchesBooleanQuery('"endpoint secret" AND NOT "node 22"', text)).toBe(true);
  });

  it("gives NOT higher precedence than AND, and AND higher than OR", () => {
    // NOT stripe OR webhook === (NOT stripe) OR webhook -> true because webhook matches.
    expect(matchesBooleanQuery("NOT stripe OR webhook", text)).toBe(true);
    // stripe OR python AND docker === stripe OR (python AND docker) -> true.
    expect(matchesBooleanQuery("stripe OR python AND docker", text)).toBe(true);
    // (stripe OR python) AND docker -> false.
    expect(matchesBooleanQuery("stripe OR (python AND docker)", text)).toBe(true);
    expect(matchesBooleanQuery("(stripe OR python) AND docker", text)).toBe(false);
  });

  it("treats malformed queries as non-matching instead of throwing", () => {
    expect(matchesBooleanQuery("stripe AND", text)).toBe(false);
    expect(matchesBooleanQuery('"unterminated phrase', text)).toBe(false);
    expect(matchesBooleanQuery("((stripe)", text)).toBe(false);
    expect(matchesBooleanQuery("", text)).toBe(false);
    expect(matchesBooleanQuery("   ", text)).toBe(false);
  });
});

describe("filterPosts", () => {
  it("drops empty, invalid URL, duplicate URL and duplicate external id posts with reasons", () => {
    const posts = [
      { url: "https://old.reddit.com/r/stripe/comments/a1/webhook/?utm_source=feed", title: "Stripe webhook 400", text: "Body" },
      { url: "https://reddit.com/r/stripe/comments/a1/webhook", title: "Stripe webhook repost", text: "Body" },
      { url: "https://example.com/post-1", title: "  ", text: "  ", externalId: "e1" },
      { url: "not a url", title: "Invalid", text: "Body" },
      { url: "https://example.com/post-2", title: "First external id", text: "Body", externalId: "ext-42" },
      { url: "https://example.com/post-3", title: "Second external id", text: "Body", externalId: " ext-42 " },
    ];

    const result = filterPosts(posts, {});
    expect(result.accepted.map((post) => post.url)).toEqual([
      "https://old.reddit.com/r/stripe/comments/a1/webhook/?utm_source=feed",
      "https://example.com/post-2",
    ]);
    expect(result.rejected.map((entry) => [entry.reason, entry.post.url])).toEqual([
      ["duplicate", "https://reddit.com/r/stripe/comments/a1/webhook"],
      ["empty", "https://example.com/post-1"],
      ["invalid_url", "not a url"],
      ["duplicate", "https://example.com/post-3"],
    ]);
    expect(result.foreignWorkspace).toBe(0);
  });

  it("applies excluded keywords, keyword requirements and boolean queries case-insensitively", () => {
    const posts = [
      { url: "https://example.com/1", title: "Stripe webhook signature failure", text: "Node 18 production" },
      { url: "https://example.com/2", title: "Stripe webhook giveaway", text: "Crypto SPAM here" },
      { url: "https://example.com/3", title: "Stripe billing", text: "No signature words" },
      { url: "https://example.com/4", title: "Unrelated post", text: "Nothing to match" },
    ];

    const result = filterPosts(posts, {
      excludedKeywords: ["spam", "Giveaway"],
      keywords: ["stripe", "webhook"],
      matchKeywords: ["STRIpe", "Webhook"],
      booleanQuery: 'stripe AND "signature failure" AND NOT python',
    });

    expect(result.accepted.map((post) => post.url)).toEqual(["https://example.com/1"]);
    expect(result.rejected.map((entry) => [entry.post.url, entry.reason])).toEqual([
      ["https://example.com/2", "excluded_keyword"],
      ["https://example.com/3", "query_mismatch"],
      ["https://example.com/4", "query_mismatch"],
    ]);
    expect(result.rejected[0]!.detail).toBe("spam");
  });

  it("requires at least one keyword from keywords and all from matchKeywords", () => {
    const posts = [
      { url: "https://example.com/1", title: "Stripe post", text: "Payout details" },
      { url: "https://example.com/2", title: "Stripe post", text: "Nothing else" },
      { url: "https://example.com/3", title: "Billing post", text: "Refund details" },
    ];

    const any = filterPosts(posts, { keywords: ["stripe", "billing"] });
    expect(any.accepted.map((post) => post.url)).toEqual([
      "https://example.com/1",
      "https://example.com/2",
      "https://example.com/3",
    ]);

    const all = filterPosts(posts, { matchKeywords: ["stripe", "payout"] });
    expect(all.accepted.map((post) => post.url)).toEqual(["https://example.com/1"]);
    expect(all.rejected.map((entry) => entry.reason)).toEqual([
      "query_mismatch",
      "query_mismatch",
    ]);
  });

  it("keeps foreign-workspace posts out of accepted and rejected output", () => {
    const posts = [
      {
        url: "https://example.com/own",
        title: "Own workspace",
        text: "Stripe webhook",
        workspaceId: "workspace-a",
      },
      {
        url: "https://example.com/foreign",
        title: "SECRET FOREIGN TITLE",
        text: "SECRET FOREIGN BODY stripe",
        workspaceId: "workspace-b",
      },
    ];

    const result = filterPosts(posts, { workspaceId: "workspace-a", keywords: ["stripe"] });
    expect(result.accepted.map((post) => post.url)).toEqual(["https://example.com/own"]);
    expect(result.rejected).toEqual([]);
    expect(result.foreignWorkspace).toBe(1);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("example.com/foreign");
    expect(serialized).not.toContain("workspace-b");
    expect(serialized).not.toContain("SECRET FOREIGN");
  });
});

describe("filterProblemInputs", () => {
  it("filters problem inputs with the same rules and isolates workspaces", () => {
    const inputs: ProblemThreadInput[] = [
      problemInput(
        conv({
          url: "https://reddit.com/r/stripe/comments/a1/webhook?utm_source=feed",
          title: "  Stripe webhook signature 400  ",
          text: `  Stripe webhook signature failure ${"x".repeat(MAX_POST_TEXT_CHARS + 20)}  `,
          postedAt: "2026-12-17T10:00:00.000Z",
        }),
        { resolution: "open" },
      ),
      problemInput(
        conv({
          url: "https://reddit.com/r/stripe/comments/a1/webhook",
          title: "Duplicate canonical URL",
          text: "Stripe webhook signature",
        }),
      ),
      problemInput(
        conv({
          url: "https://example.com/empty",
          title: " ",
          text: "",
        }),
      ),
      problemInput(
        conv({
          url: "ftp://example.com/bad",
          title: "Bad url",
          text: "Stripe webhook",
        }),
      ),
      problemInput(
        conv({
          url: "https://example.com/excluded",
          title: "Stripe webhook",
          text: "Contains forbidden word SPAM",
        }),
      ),
      problemInput(
        conv({
          url: "https://example.com/mismatch",
          title: "Docker build",
          text: "No stripe here",
        }),
      ),
      {
        workspaceId: "workspace-b",
        conversation: conv({
          url: "https://example.com/foreign",
          title: "SECRET FOREIGN",
          text: "Stripe webhook foreign body",
        }),
      },
    ];

    const result = filterProblemInputs(inputs, {
      workspaceId: "workspace-a",
      excludedKeywords: ["spam"],
      booleanQuery: "stripe AND webhook",
    });

    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0]!.conversation.title).toBe("Stripe webhook signature 400");
    expect(result.accepted[0]!.conversation.text).toHaveLength(MAX_POST_TEXT_CHARS);
    expect(result.accepted[0]!.resolution).toBe("open");
    expect(result.accepted[0]!.workspaceId).toBe("workspace-a");
    expect(result.rejected.map((entry) => [entry.input.conversation.url, entry.reason])).toEqual([
      ["https://reddit.com/r/stripe/comments/a1/webhook", "duplicate"],
      ["https://example.com/empty", "empty"],
      ["ftp://example.com/bad", "invalid_url"],
      ["https://example.com/excluded", "excluded_keyword"],
      ["https://example.com/mismatch", "query_mismatch"],
    ]);
    expect(result.foreignWorkspace).toBe(1);
    expect(JSON.stringify(result)).not.toContain("foreign body");
    expect(JSON.stringify(result)).not.toContain("SECRET FOREIGN");
  });
});
