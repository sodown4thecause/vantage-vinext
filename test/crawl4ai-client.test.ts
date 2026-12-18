import { describe, expect, it, vi } from "vitest";
import {
  crawl4aiCrawl,
  crawl4aiMarkdown,
  hasCrawl4aiConfig,
} from "@/lib/crawl4ai/client";

type CapturedCall = { url: string; init?: RequestInit };

const ENV = {
  CRAWL4AI_MCP_URL: "https://crawl4ai.example/mcp",
  CRAWL4AI_AUTH_TOKEN: "c4_secret_token",
};

const mdPayload = {
  url: "https://www.reddit.com/comments/abc1/",
  filter: "fit",
  query: "pricing",
  cache: false,
  markdown: "# Heading\n\nBody text",
  success: true,
};

function mockMcp(options: {
  mdPayload?: unknown;
  mdText?: string;
  sse?: boolean;
  sessionId?: string | null;
  initStatus?: number;
  initBody?: string;
  toolPayload?: unknown;
  rawToolText?: string;
} = {}) {
  const calls: CapturedCall[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (body.method === "initialize") {
      if (options.initStatus && options.initStatus !== 200) {
        return new Response(options.initBody ?? "secret init body", { status: options.initStatus });
      }
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (options.sessionId !== null) headers["mcp-session-id"] = options.sessionId ?? "sess-1";
      return new Response(JSON.stringify({
        jsonrpc: "2.0", id: body.id,
        result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "crawl4ai", version: "1" } },
      }), { status: 200, headers });
    }
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (body.method === "tools/call") {
      const payload = options.toolPayload ?? (options.rawToolText !== undefined
        ? { jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: options.rawToolText }] } }
        : {
          jsonrpc: "2.0", id: body.id,
          result: {
            content: [{
              type: "text",
              text: options.mdText ?? JSON.stringify(options.mdPayload ?? mdPayload),
            }],
          },
        });
      if (options.sse) {
        const progress = JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } });
        const data = `event: message\ndata: ${progress}\n\nevent: message\ndata: ${JSON.stringify(payload)}\n\n`;
        return new Response(data, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("unexpected", { status: 400 });
  });
  return { calls, fetchImpl };
}

describe("crawl4ai config", () => {
  it("detects a complete MCP configuration", () => {
    expect(hasCrawl4aiConfig(ENV)).toBe(true);
    expect(hasCrawl4aiConfig({ CRAWL4AI_MCP_URL: "https://crawl4ai.example/mcp" })).toBe(false);
    expect(hasCrawl4aiConfig({ CRAWL4AI_AUTH_TOKEN: "token" })).toBe(false);
    expect(hasCrawl4aiConfig({})).toBe(false);
  });
});

describe("crawl4aiMarkdown", () => {
  it("performs initialize, notifications/initialized and a tools/call md request", async () => {
    const { calls, fetchImpl } = mockMcp();
    const result = await crawl4aiMarkdown("https://www.reddit.com/comments/abc1/", {
      env: ENV,
      fetchImpl,
      f: "bm25",
      q: "pricing",
      c: "context-id",
      provider: "openai",
      temperature: 0.2,
    });
    expect(result).toEqual(mdPayload);
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.url).toBe("https://crawl4ai.example/mcp");

    const initHeaders = new Headers(calls[0]?.init?.headers);
    expect(initHeaders.get("x-exedev-authorization")).toBe("Bearer c4_secret_token");
    expect(initHeaders.get("accept")).toContain("application/json");
    expect(initHeaders.get("accept")).toContain("text/event-stream");
    expect(initHeaders.get("mcp-session-id")).toBeNull();
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "vantage", version: "0.1.0" },
      },
    });

    const noticeHeaders = new Headers(calls[1]?.init?.headers);
    expect(noticeHeaders.get("mcp-session-id")).toBe("sess-1");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });

    const toolHeaders = new Headers(calls[2]?.init?.headers);
    expect(toolHeaders.get("mcp-session-id")).toBe("sess-1");
    expect(toolHeaders.get("x-exedev-authorization")).toBe("Bearer c4_secret_token");
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "md",
        arguments: {
          url: "https://www.reddit.com/comments/abc1/",
          f: "bm25",
          q: "pricing",
          c: "context-id",
          provider: "openai",
          temperature: 0.2,
        },
      },
    });
  });

  it("omits unset optional arguments", async () => {
    const { calls, fetchImpl } = mockMcp();
    await crawl4aiMarkdown("https://example.com/a", { env: ENV, fetchImpl });
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "md", arguments: { url: "https://example.com/a" } },
    });
  });

  it("parses SSE text/event-stream data lines and selects the response matching the request id", async () => {
    const { fetchImpl } = mockMcp({ sse: true });
    const result = await crawl4aiMarkdown("https://www.reddit.com/comments/abc1/", { env: ENV, fetchImpl });
    expect(result).toEqual(mdPayload);
  });

  it("supports a session id and raw content text through options overrides", async () => {
    const { calls, fetchImpl } = mockMcp({ sessionId: "sess-custom", mdText: JSON.stringify({ markdown: "plain", success: false }) });
    const result = await crawl4aiMarkdown("https://example.com/a", {
      mcpUrl: "https://other.example/mcp",
      authToken: "other_token",
      fetchImpl,
    });
    expect(result).toEqual({ url: "https://example.com/a", markdown: "plain", success: false });
    expect(calls[0]?.url).toBe("https://other.example/mcp");
    expect(new Headers(calls[1]?.init?.headers).get("mcp-session-id")).toBe("sess-custom");
  });

  it("validates the URL, filter and configuration before contacting the MCP", async () => {
    const { calls, fetchImpl } = mockMcp();
    await expect(crawl4aiMarkdown("http://localhost/private", { env: ENV, fetchImpl }))
      .rejects.toThrow("A public HTTP(S) URL is required");
    await expect(crawl4aiMarkdown("https://example.com/a", { env: ENV, f: "bad" as never, fetchImpl }))
      .rejects.toThrow("Unsupported Crawl4AI filter");
    await expect(crawl4aiMarkdown("https://example.com/a", { env: {}, fetchImpl }))
      .rejects.toThrow("CRAWL4AI_MCP_URL is not configured");
    await expect(crawl4aiMarkdown("https://example.com/a", {
      env: { CRAWL4AI_MCP_URL: ENV.CRAWL4AI_MCP_URL }, fetchImpl,
    })).rejects.toThrow("CRAWL4AI_AUTH_TOKEN is not configured");
    expect(calls).toHaveLength(0);
  });

  it("fails safely on MCP errors without leaking tokens or raw bodies", async () => {
    const noSession = mockMcp({ sessionId: null });
    await expect(crawl4aiMarkdown("https://example.com/a", { env: ENV, fetchImpl: noSession.fetchImpl }))
      .rejects.toThrow("Crawl4AI MCP session was not established");
    expect(noSession.calls).toHaveLength(1);

    const initFailed = mockMcp({ initStatus: 500, initBody: "raw body c4_secret_token" });
    const initError = await crawl4aiMarkdown("https://example.com/a", { env: ENV, fetchImpl: initFailed.fetchImpl })
      .catch((e: unknown) => e);
    expect((initError as Error).message).toBe("Crawl4AI MCP request failed (500)");
    expect((initError as Error).message).not.toContain("c4_secret_token");
    expect((initError as Error).message).not.toContain("raw body");

    const rejected = mockMcp({
      toolPayload: { jsonrpc: "2.0", id: 2, error: { code: -32000, message: "raw upstream detail" } },
    });
    const rejectedError = await crawl4aiMarkdown("https://example.com/a", { env: ENV, fetchImpl: rejected.fetchImpl })
      .catch((e: unknown) => e);
    expect((rejectedError as Error).message).toBe("Crawl4AI MCP request rejected");
    expect((rejectedError as Error).message).not.toContain("raw upstream detail");

    const toolError = mockMcp({
      toolPayload: { jsonrpc: "2.0", id: 2, result: { isError: true, content: [] } },
    });
    await expect(crawl4aiMarkdown("https://example.com/a", { env: ENV, fetchImpl: toolError.fetchImpl }))
      .rejects.toThrow("Crawl4AI tool call failed");

    const badJson = mockMcp({ rawToolText: "not json" });
    await expect(crawl4aiMarkdown("https://example.com/a", { env: ENV, fetchImpl: badJson.fetchImpl }))
      .rejects.toThrow("Invalid Crawl4AI response");

    const badShape = mockMcp({ mdText: JSON.stringify({ markdown: 42, success: true }) });
    await expect(crawl4aiMarkdown("https://example.com/a", { env: ENV, fetchImpl: badShape.fetchImpl }))
      .rejects.toThrow("Invalid Crawl4AI response");
  });

  it("honours an already-aborted signal with no fetch", async () => {
    const { calls, fetchImpl } = mockMcp();
    const controller = new AbortController();
    controller.abort();
    await expect(crawl4aiMarkdown("https://example.com/a", {
      env: ENV, fetchImpl, signal: controller.signal,
    })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe("crawl4aiCrawl", () => {
  it("calls the crawl tool with a deduped capped URL list and maps results", async () => {
    const crawlText = JSON.stringify({
      results: [
        { url: "https://example.com/a", markdown: "# A", success: true },
        { url: "https://example.com/b", markdown: "B", success: false },
      ],
    });
    const { calls, fetchImpl } = mockMcp({ rawToolText: crawlText });
    const urls = [
      "https://example.com/a",
      "https://example.com/a",
      ...Array.from({ length: 12 }, (_, i) => `https://example.com/page-${i}`),
      "http://localhost/x",
    ];
    const results = await crawl4aiCrawl(urls, { env: ENV, fetchImpl });
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "crawl",
        arguments: {
          urls: [
            "https://example.com/a",
            ...Array.from({ length: 9 }, (_, i) => `https://example.com/page-${i}`),
          ],
        },
      },
    });
    expect(results).toEqual([
      { url: "https://example.com/a", markdown: "# A", success: true },
      { url: "https://example.com/b", markdown: "B", success: false },
    ]);
    await expect(crawl4aiCrawl([], { env: ENV, fetchImpl })).rejects.toThrow("at least one public URL");
  });
});
