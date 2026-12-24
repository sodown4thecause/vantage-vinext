import { describe, expect, it, vi } from "vitest";
import { redditCollector } from "@/lib/collectors/reddit";

type Captured = {
  search: URL[];
  fetchBodies: Array<{ urls: string[]; format?: string; purpose?: string }>;
  md: string[];
  all: Array<{ url: string; init?: RequestInit }>;
};

const TINYFISH_ENV = { TINY_FISH_API_KEY: "tf_secret", NODE_ENV: "test" };
const CRAWL_ENV = {
  ...TINYFISH_ENV,
  CRAWL4AI_MCP_URL: "https://crawl4ai.example/mcp",
  CRAWL4AI_AUTH_TOKEN: "c4_secret_token",
};

const redditRow = (id: string, extra: Record<string, unknown> = {}) => ({
  position: 1,
  site_name: "Reddit",
  title: `Thread ${id}`,
  snippet: `snippet ${id}`,
  url: `https://www.reddit.com/r/dev/comments/${id}/thread/`,
  date: "2026-12-10",
  ...extra,
});

const searchResponse = (results: unknown[], query = "dev tools") => ({
  query,
  total_results: results.length,
  page: 1,
  results,
});

function mockServices(options: {
  onSearch: (url: URL) => unknown | Response;
  onFetch?: (urls: string[]) => unknown | Response;
  onMd?: (url: string) => unknown | Response;
} = { onSearch: () => searchResponse([]) }) {
  const calls: Captured = { search: [], fetchBodies: [], md: [], all: [] };
  const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
    calls.all.push({ url: input, init });
    const url = new URL(input);
    if (url.hostname === "api.search.tinyfish.ai") {
      calls.search.push(url);
      const result = options.onSearch(url);
      if (result instanceof Response) return result;
      return new Response(JSON.stringify(result), { status: 200 });
    }
    if (url.hostname === "api.fetch.tinyfish.ai") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.fetchBodies.push(body);
      const result = options.onFetch ? options.onFetch(body.urls) : { results: [], errors: [] };
      if (result instanceof Response) return result;
      return new Response(JSON.stringify(result), { status: 200 });
    }
    if (input === "https://crawl4ai.example/mcp") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (body.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } }), {
          status: 200,
          headers: { "content-type": "application/json", "mcp-session-id": "sess-1" },
        });
      }
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (body.method === "tools/call") {
        const params = body.params as { name: string; arguments: { url: string } };
        calls.md.push(params.arguments.url);
        const result = options.onMd?.(params.arguments.url);
        if (result instanceof Response) return result;
        if (result === undefined) {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { isError: true, content: [] } }), {
            status: 200, headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({
          jsonrpc: "2.0", id: body.id,
          result: { content: [{ type: "text", text: JSON.stringify(result) }] },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
    }
    return new Response("unexpected", { status: 400 });
  });
  return { calls, fetchImpl };
}

const ctx = (config: Record<string, unknown>) => ({
  workspaceId: "ws-1",
  sourceId: "src-reddit",
  config,
});

describe("reddit collector, TinyFish rung", () => {
  it("discovers reddit threads with TinyFish search, canonicalizes/dedupes and enriches via TinyFish Fetch", async () => {
    const { calls, fetchImpl } = mockServices({
      onSearch: () => searchResponse([
        redditRow("abc1", { url: "https://www.reddit.com/r/dev/comments/abc1/thread/?utm_source=x#frag" }),
        redditRow("abc1", { url: "https://old.reddit.com/r/dev/comments/abc1/other_slug/" }),
        redditRow("abc2"),
        { position: 4, title: "Not reddit", snippet: "x", url: "https://example.com/thread" },
        { position: 5, title: "Wiki", snippet: "x", url: "https://www.reddit.com/r/dev/wiki/index" },
      ]),
      onFetch: (urls) => ({
        results: urls.map(url => ({
          url,
          text: url.includes("abc1") ? "# Thread abc1\n\nBody one" : "# Thread abc2\n\nBody two",
          format: "markdown",
        })),
        errors: [],
      }),
    });
    const result = await redditCollector.run(ctx({ query: "dev tools", limit: 10, lookbackHours: 24 }), {
      env: TINYFISH_ENV, fetchImpl,
    });

    expect(calls.search).toHaveLength(1);
    expect(calls.search[0]?.searchParams.get("query")).toBe("dev tools");
    expect(calls.search[0]?.searchParams.get("include_domains")).toBe("reddit.com");
    expect(calls.search[0]?.searchParams.get("recency_minutes")).toBe("1440");
    expect(calls.fetchBodies).toHaveLength(1);
    expect(calls.fetchBodies[0]?.urls).toEqual([
      "https://www.reddit.com/comments/abc1/",
      "https://www.reddit.com/comments/abc2/",
    ]);
    expect(calls.fetchBodies[0]?.format).toBe("markdown");

    expect(result.partial).toBeUndefined();
    expect(result.failures).toBeUndefined();
    expect(result.conversations).toHaveLength(2);
    expect(result.conversations[0]).toMatchObject({
      url: "https://www.reddit.com/comments/abc1/",
      title: "Thread abc1",
      text: "# Thread abc1\n\nBody one",
      postedAt: "2026-12-10T00:00:00.000Z",
      provenance: { provider: "tinyfish", sourceType: "reddit", mocked: false, query: "dev tools" },
    });
    expect(result.conversations[1]).toMatchObject({
      url: "https://www.reddit.com/comments/abc2/",
      text: "# Thread abc2\n\nBody two",
      provenance: { provider: "tinyfish", sourceType: "reddit", mocked: false, query: "dev tools" },
    });
    expect(result.nextState).toEqual({ cursor: null });
  });

  it("enriches via Crawl4AI MCP first and falls back to TinyFish Fetch for failures, recording partial coverage", async () => {
    const { calls, fetchImpl } = mockServices({
      onSearch: () => searchResponse([redditRow("abc1"), redditRow("abc2")]),
      onMd: (url) => url.includes("abc1")
        ? { url, success: true, markdown: "# From Crawl4AI\n\nBody" }
        : { url, success: false, markdown: "" },
      onFetch: (urls) => ({
        results: urls.map(url => ({ url, text: "Fetch fallback body", format: "markdown" })),
        errors: [],
      }),
    });
    const result = await redditCollector.run(ctx({ query: "dev tools" }), {
      env: CRAWL_ENV, fetchImpl,
    });
    expect(calls.md).toEqual([
      "https://www.reddit.com/comments/abc1/",
      "https://www.reddit.com/comments/abc2/",
    ]);
    expect(calls.fetchBodies).toHaveLength(1);
    expect(calls.fetchBodies[0]?.urls).toEqual(["https://www.reddit.com/comments/abc2/"]);
    expect(result.conversations[0]?.text).toBe("# From Crawl4AI\n\nBody");
    expect(result.conversations[1]?.text).toBe("Fetch fallback body");
    expect(result.partial).toBe(true);
    expect(result.failures?.some(f => f.startsWith("crawl4ai:"))).toBe(true);
    expect(result.conversations[0]?.provenance.provider).toBe("tinyfish");
  });

  it("falls back to search snippets and records failures when every enrichment provider fails", async () => {
    const { fetchImpl } = mockServices({
      onSearch: () => searchResponse([redditRow("abc1")]),
      onMd: () => undefined,
      onFetch: () => ({ results: [], errors: ["https://fetch.example timed out"] }),
    });
    const result = await redditCollector.run(ctx({ query: "dev tools", content: "auto" }), {
      env: CRAWL_ENV, fetchImpl,
    });
    expect(result.conversations).toHaveLength(1);
    expect(result.conversations[0]?.text).toBe("snippet abc1");
    expect(result.partial).toBe(true);
    const failures = (result.failures ?? []).join("\n");
    expect(failures).toContain("crawl4ai");
    expect(failures).toContain("tinyfish-fetch");
    expect(failures).not.toContain("tf_secret");
    expect(failures).not.toContain("c4_secret_token");
  });

  it("skips enrichment in content: snippet mode and uses only TinyFish Fetch in content: tinyfish mode", async () => {
    const snippetRun = mockServices({
      onSearch: () => searchResponse([redditRow("abc1")]),
    });
    const snippets = await redditCollector.run(ctx({ query: "dev tools", content: "snippet" }), {
      env: CRAWL_ENV, fetchImpl: snippetRun.fetchImpl,
    });
    expect(snippets.conversations[0]?.text).toBe("snippet abc1");
    expect(snippetRun.calls.md).toHaveLength(0);
    expect(snippetRun.calls.fetchBodies).toHaveLength(0);
    expect(snippets.partial).toBeUndefined();

    const fetchRun = mockServices({
      onSearch: () => searchResponse([redditRow("abc1")]),
      onFetch: (urls) => ({ results: urls.map(url => ({ url, text: "fetched text" })), errors: [] }),
    });
    const fetched = await redditCollector.run(ctx({ query: "dev tools", content: "tinyfish" }), {
      env: CRAWL_ENV, fetchImpl: fetchRun.fetchImpl,
    });
    expect(fetchRun.calls.md).toHaveLength(0);
    expect(fetchRun.calls.fetchBodies).toHaveLength(1);
    expect(fetched.conversations[0]?.text).toBe("fetched text");
  });

  it("records a failed query as partial and continues with remaining queries, clamping limits and recency", async () => {
    const { calls, fetchImpl } = mockServices({
      onSearch: (url) => {
        const query = url.searchParams.get("query");
        if (query === "first") return new Response("raw upstream body tf_secret", { status: 500 });
        return searchResponse([redditRow("abc1")], "second");
      },
      onFetch: (urls) => ({ results: urls.map(url => ({ url, text: "body" })), errors: [] }),
    });
    const result = await redditCollector.run(ctx({
      queries: ["first", "second"], limit: 100, lookbackHours: 99999,
    }), { env: TINYFISH_ENV, fetchImpl });
    expect(calls.search).toHaveLength(2);
    expect(calls.search[1]?.searchParams.get("recency_minutes")).toBe("43200");
    expect(result.conversations).toHaveLength(1);
    expect(result.conversations[0]?.text).toBe("body");
    expect(result.conversations[0]?.provenance.query).toBe("second");
    expect(result.partial).toBe(true);
    const failures = (result.failures ?? []).join("\n");
    expect(failures).toContain("TinyFish search failed (500)");
    expect(failures).not.toContain("tf_secret");
    expect(failures).not.toContain("raw upstream body");
  });

  it("honours explicit recencyMinutes and validates config before any network call", async () => {
    const { calls, fetchImpl } = mockServices({
      onSearch: () => searchResponse([redditRow("abc1")]),
      onFetch: (urls) => ({ results: urls.map(url => ({ url, text: "body" })), errors: [] }),
    });
    await redditCollector.run(ctx({ query: "dev tools", recencyMinutes: 30, content: "snippet" }), {
      env: TINYFISH_ENV, fetchImpl,
    });
    expect(calls.search[0]?.searchParams.get("recency_minutes")).toBe("30");

    await expect(redditCollector.run(ctx({}), { env: TINYFISH_ENV, fetchImpl }))
      .rejects.toThrow("Reddit collector needs a search phrase");
    const controller = new AbortController();
    controller.abort();
    await expect(redditCollector.run({ ...ctx({ query: "dev tools" }), signal: controller.signal }, {
      env: TINYFISH_ENV, fetchImpl,
    })).rejects.toThrow();
    expect(calls.search).toHaveLength(1);
  });
});
