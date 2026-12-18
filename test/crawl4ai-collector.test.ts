import { describe, expect, it, vi } from "vitest";
import { crawl4aiCollector } from "@/lib/collectors/crawl4ai";

type Captured = {
  mdArgs: Array<Record<string, unknown>>;
  calls: Array<{ url: string; init?: RequestInit }>;
};

const ENV = {
  CRAWL4AI_MCP_URL: "https://crawl4ai.example/mcp",
  CRAWL4AI_AUTH_TOKEN: "c4_secret_token",
};

function mockCrawl(options: {
  onMd: (args: Record<string, unknown>) => unknown | Response;
}) {
  const captured: Captured = { mdArgs: [], calls: [] };
  const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
    captured.calls.push({ url: input, init });
    if (input !== "https://crawl4ai.example/mcp") return new Response("unexpected", { status: 400 });
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (body.method === "initialize") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } }), {
        status: 200, headers: { "content-type": "application/json", "mcp-session-id": "sess-1" },
      });
    }
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (body.method === "tools/call") {
      const params = body.params as { name: string; arguments: Record<string, unknown> };
      captured.mdArgs.push(params.arguments);
      const result = options.onMd(params.arguments);
      if (result instanceof Response) return result;
      return new Response(JSON.stringify({
        jsonrpc: "2.0", id: body.id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("unexpected", { status: 400 });
  });
  return { captured, fetchImpl };
}

const ctx = (config: Record<string, unknown>) => ({
  workspaceId: "ws-1",
  sourceId: "src-crawl",
  config,
});

describe("crawl4ai collector", () => {
  it("dedupes URLs, crawls each via md, derives titles and preserves the source permalink", async () => {
    const markdownByUrl: Record<string, string> = {
      "https://www.reddit.com/comments/abc1/": "# Reddit Heading\n\nBody reddit",
      "https://example.com/article": "Plain first line\n\nMore text",
    };
    const { captured, fetchImpl } = mockCrawl({
      onMd: (args) => ({ url: args.url, filter: "fit", markdown: markdownByUrl[String(args.url)], success: true }),
    });
    const rawReddit = "https://www.reddit.com/r/dev/comments/abc1/thread/?utm_source=x";
    const result = await crawl4aiCollector.run(ctx({
      urls: [
        rawReddit,
        "https://www.reddit.com/r/dev/comments/abc1/other/",
        "https://example.com/article",
        "http://localhost/private",
      ],
      f: "fit",
      limit: 10,
    }), { env: ENV, fetchImpl });

    expect(captured.mdArgs).toEqual([
      { url: "https://www.reddit.com/comments/abc1/", f: "fit" },
      { url: "https://example.com/article", f: "fit" },
    ]);
    expect(result.partial).toBeUndefined();
    expect(result.conversations).toHaveLength(2);
    expect(result.conversations[0]).toEqual({
      url: "https://www.reddit.com/comments/abc1/",
      title: "Reddit Heading",
      text: "# Reddit Heading\n\nBody reddit",
      provenance: {
        provider: "crawl4ai",
        sourceType: "reddit",
        mocked: false,
        sourceUrl: rawReddit,
      },
    });
    expect(result.conversations[1]).toEqual({
      url: "https://example.com/article",
      title: "Plain first line",
      text: "Plain first line\n\nMore text",
      provenance: { provider: "crawl4ai", sourceType: "web_search", mocked: false },
    });
  });

  it("caps URLs at 10 and honours limit, accepting filter as an alias for f", async () => {
    const { captured, fetchImpl } = mockCrawl({
      onMd: (args) => ({ url: args.url, markdown: "# Heading", success: true }),
    });
    const urls = Array.from({ length: 12 }, (_, i) => `https://example.com/page-${i}`);
    const limited = await crawl4aiCollector.run(ctx({ urls, limit: 3, filter: "raw" }), {
      env: ENV, fetchImpl,
    });
    expect(limited.conversations).toHaveLength(3);
    expect(captured.mdArgs).toHaveLength(3);
    expect(captured.mdArgs[0]).toEqual({ url: "https://example.com/page-0", f: "raw" });

    const capped = await crawl4aiCollector.run(ctx({ urls }), { env: ENV, fetchImpl });
    expect(capped.conversations).toHaveLength(10);
    expect(captured.mdArgs.length).toBe(13);
  });

  it("records per-URL failures as partial and continues remaining URLs without leaking secrets", async () => {
    const { fetchImpl } = mockCrawl({
      onMd: (args) => {
        const url = String(args.url);
        if (url.endsWith("/ok")) return { url, markdown: "# Good\n\nBody", success: true };
        if (url.endsWith("/http-error")) return new Response("raw body c4_secret_token", { status: 500 });
        return { url, markdown: "", success: false };
      },
    });
    const result = await crawl4aiCollector.run(ctx({
      urls: [
        "https://example.com/http-error",
        "https://example.com/ok",
        "https://example.com/failed",
      ],
    }), { env: ENV, fetchImpl });
    expect(result.conversations).toHaveLength(1);
    expect(result.conversations[0]?.url).toBe("https://example.com/ok");
    expect(result.partial).toBe(true);
    expect(result.failures).toHaveLength(2);
    const failures = (result.failures ?? []).join("\n");
    expect(failures).toContain("https://example.com/http-error: Crawl4AI MCP request failed (500)");
    expect(failures).toContain("https://example.com/failed: crawl failed");
    expect(failures).not.toContain("c4_secret_token");
    expect(failures).not.toContain("raw body");
  });

  it("validates urls and filter before any network call and honours abort signals", async () => {
    const { captured, fetchImpl } = mockCrawl({
      onMd: (args) => ({ url: args.url, markdown: "# H", success: true }),
    });
    await expect(crawl4aiCollector.run(ctx({ urls: [] }), { env: ENV, fetchImpl }))
      .rejects.toThrow("Crawl4AI collector needs at least one public URL");
    await expect(crawl4aiCollector.run(ctx({ urls: ["http://localhost/x"] }), { env: ENV, fetchImpl }))
      .rejects.toThrow("Crawl4AI collector needs at least one public URL");
    await expect(crawl4aiCollector.run(ctx({ urls: ["https://example.com/a"], f: "nope" }), { env: ENV, fetchImpl }))
      .rejects.toThrow("Unsupported Crawl4AI filter");
    expect(captured.calls).toHaveLength(0);

    const controller = new AbortController();
    controller.abort();
    await expect(crawl4aiCollector.run({
      ...ctx({ urls: ["https://example.com/a"] }), signal: controller.signal,
    }, { env: ENV, fetchImpl })).rejects.toThrow();
    expect(captured.calls).toHaveLength(0);
  });
});
