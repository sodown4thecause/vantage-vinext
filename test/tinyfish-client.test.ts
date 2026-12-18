import { describe, expect, it, vi } from "vitest";
import {
  MAX_TINYFISH_FETCH_URLS,
  tinyfishApiKey,
  tinyfishFetch,
  tinyfishSearch,
} from "@/lib/tinyfish/client";

type CapturedCall = { url: string; init?: RequestInit };

function fakeFetch(payload: unknown, status = 200) {
  const calls: CapturedCall[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof payload === "string" ? payload : JSON.stringify(payload), { status });
  });
  return { calls, fetchImpl };
}

const searchPayload = {
  query: "reddit threads",
  total_results: 42,
  page: 2,
  results: [
    { position: 1, site_name: "Reddit", title: "Which tool?", snippet: "compare tools", url: "https://www.reddit.com/r/dev/comments/abc1/which_tool/", date: "2026-12-10" },
    { position: 2, title: "no url row" },
    { position: 3, site_name: "Reddit", title: "Second", snippet: "more", url: "https://old.reddit.com/r/dev/comments/abc2/second/" },
    { position: 4, title: "bad url", snippet: "x", url: "javascript:alert(1)" },
    "invalid row",
  ],
};

const fetchPayload = {
  results: [
    { url: "https://www.reddit.com/comments/abc1/", final_url: "https://www.reddit.com/r/dev/comments/abc1/which_tool/",
      title: "Which tool?", description: "desc", language: "en", format: "markdown", text: "# Title\n\nThread body",
      author: "builder", published_date: "2026-12-10" },
    { url: "https://evil.example/page", text: 42 },
    { text: "missing url" },
  ],
  errors: ["https://slow.example timed out"],
};

describe("tinyfish API key resolution", () => {
  it("accepts TINY_FISH_API_KEY and TINYFISH_API_KEY (canonical wins when both set)", () => {
    expect(tinyfishApiKey({ TINY_FISH_API_KEY: "tf_a" })).toBe("tf_a");
    expect(tinyfishApiKey({ TINYFISH_API_KEY: "tf_b" })).toBe("tf_b");
    expect(tinyfishApiKey({ TINYFISH_API_KEY: "tf_b", TINY_FISH_API_KEY: "tf_a" })).toBe("tf_b");
    expect(tinyfishApiKey({})).toBeUndefined();
  });
});

describe("tinyfishSearch", () => {
  it("GETs api.search.tinyfish.ai with snake_case query params and X-API-Key", async () => {
    const { calls, fetchImpl } = fakeFetch(searchPayload);
    const result = await tinyfishSearch("reddit threads", {
      env: { TINY_FISH_API_KEY: "tf_secret" },
      purpose: "community research",
      includeDomains: ["reddit.com", "news.ycombinator.com"],
      excludeDomains: "spam.example",
      recencyMinutes: 60,
      afterDate: "2026-12-01",
      beforeDate: "2026-12-18",
      location: "us",
      language: "en",
      page: 2,
      domainType: "discussion",
      limit: 2,
      fetchImpl,
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe("https://api.search.tinyfish.ai");
    expect(url.pathname).toBe("/");
    expect(calls[0]?.init?.method).toBe("GET");
    expect(new Headers(calls[0]?.init?.headers).get("x-api-key")).toBe("tf_secret");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: "reddit threads",
      purpose: "community research",
      include_domains: "reddit.com,news.ycombinator.com",
      exclude_domains: "spam.example",
      recency_minutes: "60",
      after_date: "2026-12-01",
      before_date: "2026-12-18",
      location: "us",
      language: "en",
      page: "2",
      domain_type: "discussion",
    });

    expect(result).toEqual({
      query: "reddit threads",
      totalResults: 42,
      page: 2,
      results: [
        { position: 1, siteName: "Reddit", title: "Which tool?", snippet: "compare tools",
          url: "https://www.reddit.com/r/dev/comments/abc1/which_tool/", date: "2026-12-10" },
        { position: 3, siteName: "Reddit", title: "Second", snippet: "more",
          url: "https://old.reddit.com/r/dev/comments/abc2/second/" },
      ],
    });
  });

  it("accepts include_domains as a string and the TINYFISH_API_KEY alias", async () => {
    const { calls, fetchImpl } = fakeFetch({ results: [] });
    await tinyfishSearch("q", { env: { TINYFISH_API_KEY: "tf_alias" }, includeDomains: "reddit.com", fetchImpl });
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("include_domains")).toBe("reddit.com");
    expect(new Headers(calls[0]?.init?.headers).get("x-api-key")).toBe("tf_alias");
  });

  it("requires a key and a query before any network call", async () => {
    const { calls, fetchImpl } = fakeFetch(searchPayload);
    await expect(tinyfishSearch("q", { env: {}, fetchImpl })).rejects.toThrow("TINY_FISH_API_KEY is not configured");
    await expect(tinyfishSearch("   ", { env: { TINY_FISH_API_KEY: "tf_secret" }, fetchImpl })).rejects.toThrow("query");
    expect(calls).toHaveLength(0);
  });

  it("surfaces HTTP failures and malformed payloads without leaking key or body", async () => {
    const unauthorized = fakeFetch("raw upstream body tf_secret", 401);
    const err = await tinyfishSearch("q", { env: { TINY_FISH_API_KEY: "tf_secret" }, fetchImpl: unauthorized.fetchImpl })
      .catch((e: unknown) => e);
    expect((err as Error).message).toBe("TinyFish search failed (401)");
    expect((err as Error).message).not.toContain("tf_secret");
    expect((err as Error).message).not.toContain("raw upstream body");

    const badJson = fakeFetch("not json");
    await expect(tinyfishSearch("q", { env: { TINY_FISH_API_KEY: "tf_secret" }, fetchImpl: badJson.fetchImpl }))
      .rejects.toThrow("Invalid TinyFish search response");

    const noResults = fakeFetch({ query: "q" });
    await expect(tinyfishSearch("q", { env: { TINY_FISH_API_KEY: "tf_secret" }, fetchImpl: noResults.fetchImpl }))
      .rejects.toThrow("Invalid TinyFish search response");
  });

  it("honours an already-aborted signal with no fetch", async () => {
    const { calls, fetchImpl } = fakeFetch(searchPayload);
    const controller = new AbortController();
    controller.abort();
    await expect(tinyfishSearch("q", {
      env: { TINY_FISH_API_KEY: "tf_secret" }, fetchImpl, signal: controller.signal,
    })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe("tinyfishFetch", () => {
  it("POSTs /fetch with format, purpose and a capped deduped URL list", async () => {
    const { calls, fetchImpl } = fakeFetch(fetchPayload);
    const urls = [
      ...Array.from({ length: 12 }, (_, i) => `https://example.com/page-${i}`),
      "https://example.com/page-0",
      "http://localhost/private",
    ];
    const result = await tinyfishFetch(urls, {
      env: { TINY_FISH_API_KEY: "tf_secret" },
      format: "markdown",
      purpose: "read threads",
      fetchImpl,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.fetch.tinyfish.ai");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(new Headers(calls[0]?.init?.headers).get("x-api-key")).toBe("tf_secret");
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body).toEqual({
      urls: Array.from({ length: MAX_TINYFISH_FETCH_URLS }, (_, i) => `https://example.com/page-${i}`),
      format: "markdown",
      purpose: "read threads",
    });
    expect(result).toEqual({
      results: [{
        url: "https://www.reddit.com/comments/abc1/",
        finalUrl: "https://www.reddit.com/r/dev/comments/abc1/which_tool/",
        title: "Which tool?", description: "desc", language: "en", format: "markdown",
        text: "# Title\n\nThread body", author: "builder", publishedDate: "2026-12-10",
      }],
      errors: ["https://slow.example timed out"],
    });
  });

  it("omits optional fields when unset and requires at least one public URL and a key", async () => {
    const { calls, fetchImpl } = fakeFetch({ results: [], errors: [] });
    await tinyfishFetch(["https://example.com/a"], { env: { TINYFISH_API_KEY: "tf_alias" }, fetchImpl });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ urls: ["https://example.com/a"] });

    await expect(tinyfishFetch([], { env: { TINY_FISH_API_KEY: "tf_secret" }, fetchImpl }))
      .rejects.toThrow("at least one public URL");
    await expect(tinyfishFetch(["http://localhost/x"], { env: { TINY_FISH_API_KEY: "tf_secret" }, fetchImpl }))
      .rejects.toThrow("at least one public URL");
    await expect(tinyfishFetch(["https://example.com/a"], { env: {}, fetchImpl }))
      .rejects.toThrow("TINY_FISH_API_KEY is not configured");
  });

  it("rejects unsupported formats, HTTP errors and malformed responses safely", async () => {
    const { fetchImpl } = fakeFetch(fetchPayload);
    await expect(tinyfishFetch(["https://example.com/a"], {
      env: { TINY_FISH_API_KEY: "tf_secret" },
      format: "pdf" as never,
      fetchImpl,
    })).rejects.toThrow("Unsupported TinyFish fetch format");

    const failed = fakeFetch("secret body", 503);
    await expect(tinyfishFetch(["https://example.com/a"], {
      env: { TINY_FISH_API_KEY: "tf_secret" }, fetchImpl: failed.fetchImpl,
    })).rejects.toThrow("TinyFish fetch failed (503)");

    const malformed = fakeFetch({ results: "nope" });
    await expect(tinyfishFetch(["https://example.com/a"], {
      env: { TINY_FISH_API_KEY: "tf_secret" }, fetchImpl: malformed.fetchImpl,
    })).rejects.toThrow("Invalid TinyFish fetch response");
  });
});
