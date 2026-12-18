import { describe, expect, it, vi } from "vitest";
import {
  ALEXANDRIA_SHAPE_ERROR,
  FALLBACK_FIRECRAWL_CREDIT_USD,
  X_ALEXANDRIA_ESTIMATED_CREDITS,
  alexandriaXSearch,
  firecrawlAlexandria,
  firecrawlCreditUsd,
  xAlexandriaConfig,
} from "@/lib/firecrawl/alexandria";
import { PaidCallDeniedError, type PaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

type CapturedCall = { url: string; init?: RequestInit };

function fakeFetch(payload: unknown, status = 200) {
  const calls: CapturedCall[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof payload === "string" ? payload : JSON.stringify(payload), { status });
  });
  return { calls, fetchImpl };
}

const tweet = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: `post ${id}`,
  handle: "builder",
  displayName: "Builder",
  createdAt: "2026-10-06T12:00:00Z",
  likeCount: 5,
  replyCount: 1,
  retweetCount: 2,
  viewCount: 99,
  isRetweet: false,
  isReply: false,
  lang: "en",
  ...extra,
});

const okPayload = (tweets: unknown[] = [tweet("123")]) => ({
  success: true,
  scrape_id: "scrape-1",
  data: {
    alexandria: [
      {
        provider: "fiber-ai",
        capability: "x/search",
        creditsCost: 12,
        data: { output: { tweets, cursor: "next-1" } },
      },
    ],
    creditsCost: 12,
  },
});

describe("Firecrawl Alexandria config", () => {
  it("defaults X search to fiber-ai / x/search and honours env overrides", () => {
    expect(xAlexandriaConfig({})).toEqual({ provider: "fiber-ai", capability: "x/search" });
    expect(xAlexandriaConfig({ FIRECRAWL_X_PROVIDER: "  scrapecreators ", FIRECRAWL_X_CAPABILITY: " x/search-v2 " }))
      .toEqual({ provider: "scrapecreators", capability: "x/search-v2" });
    expect(xAlexandriaConfig({ FIRECRAWL_X_PROVIDER: " ", FIRECRAWL_X_CAPABILITY: "" }))
      .toEqual({ provider: "fiber-ai", capability: "x/search" });
    expect(X_ALEXANDRIA_ESTIMATED_CREDITS).toBe(20);
  });

  it("uses FIRECRAWL_CREDIT_USD when positive and a documented conservative fallback otherwise", () => {
    expect(firecrawlCreditUsd({ FIRECRAWL_CREDIT_USD: "0.002" })).toBe(0.002);
    expect(firecrawlCreditUsd({})).toBe(FALLBACK_FIRECRAWL_CREDIT_USD);
    expect(firecrawlCreditUsd({ FIRECRAWL_CREDIT_USD: "0" })).toBe(FALLBACK_FIRECRAWL_CREDIT_USD);
    expect(firecrawlCreditUsd({ FIRECRAWL_CREDIT_USD: "nope" })).toBe(FALLBACK_FIRECRAWL_CREDIT_USD);
    expect(FALLBACK_FIRECRAWL_CREDIT_USD).toBeGreaterThan(0);
  });
});

describe("firecrawlAlexandria", () => {
  it("POSTs /v2/scrape with auth, x-request-id and the alexandria entry, then parses safely", async () => {
    const { calls, fetchImpl } = fakeFetch(okPayload());
    let seenCall: PaidCall | undefined;
    let seenCost: number | undefined;
    const gate: PaidCallGate = async (call, work) => {
      seenCall = call;
      const outcome = await work();
      seenCost = outcome.costUsd;
      return outcome.value;
    };
    const result = await firecrawlAlexandria(
      {
        provider: "fiber-ai",
        capability: "x/search",
        options: { query: "social listening" },
        requestId: "req-1",
        timeout: 15_000,
      },
      {
        apiKey: "fc_secret",
        creditUsd: 0.001,
        estimateCredits: 20,
        action: "x_search",
        context: { workspaceId: "ws-1", sourceKey: "x" },
        gate,
        fetchImpl,
      },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.firecrawl.dev/v2/scrape");
    expect(calls[0]?.init?.method).toBe("POST");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer fc_secret");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-request-id")).toBe("req-1");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      alexandria: [
        {
          provider: "fiber-ai",
          capability: "x/search",
          options: { query: "social listening" },
          requestId: "req-1",
          timeout: 15_000,
        },
      ],
    });

    expect(seenCall).toMatchObject({
      context: { workspaceId: "ws-1", sourceKey: "x" },
      provider: "firecrawl",
      action: "x_search",
      estimateUsd: 20 * 0.001,
    });
    expect(seenCost).toBe(12 * 0.001);
    expect(result).toEqual({
      scrapeId: "scrape-1",
      creditsCost: 12,
      items: [
        {
          provider: "fiber-ai",
          capability: "x/search",
          creditsCost: 12,
          data: { output: { tweets: [tweet("123")], cursor: "next-1" } },
        },
      ],
    });
  });

  it("requires an API key and never calls fetch without one", async () => {
    const { calls, fetchImpl } = fakeFetch(okPayload());
    await expect(
      firecrawlAlexandria(
        { provider: "fiber-ai", capability: "x/search", options: { query: "q" } },
        { env: {}, fetchImpl },
      ),
    ).rejects.toThrow("FIRECRAWL_API_KEY is not configured");
    expect(calls).toHaveLength(0);
  });

  it("keeps paid-call denials terminal with no network call", async () => {
    const { calls, fetchImpl } = fakeFetch(okPayload());
    const gate: PaidCallGate = async () => {
      throw new PaidCallDeniedError("daily budget exhausted", "firecrawl");
    };
    await expect(
      firecrawlAlexandria(
        { provider: "fiber-ai", capability: "x/search", options: { query: "q" } },
        { apiKey: "fc_secret", creditUsd: 0.001, fetchImpl, gate },
      ),
    ).rejects.toBeInstanceOf(PaidCallDeniedError);
    expect(calls).toHaveLength(0);
  });

  it.each([
    [{ success: false, data: { alexandria: [] } }, "Invalid Firecrawl Alexandria response"],
    [{ success: true, data: {} }, "Invalid Firecrawl Alexandria response"],
    [{ success: true, data: { alexandria: [{ provider: "fiber-ai" }] } }, "Invalid Firecrawl Alexandria response"],
    ["not json", "Invalid Firecrawl Alexandria response"],
  ])("rejects malformed responses safely (%#)", async (payload, message) => {
    const { fetchImpl } = fakeFetch(payload);
    await expect(
      firecrawlAlexandria(
        { provider: "fiber-ai", capability: "x/search", options: { query: "q" } },
        { apiKey: "fc_secret", creditUsd: 0.001, fetchImpl },
      ),
    ).rejects.toThrow(message);
  });

  it("throws a status-only error on HTTP failure without leaking the provider body or key", async () => {
    const { fetchImpl } = fakeFetch("provider secret body fc_secret", 500);
    const error = await firecrawlAlexandria(
      { provider: "fiber-ai", capability: "x/search", options: { query: "q" } },
      { apiKey: "fc_secret", creditUsd: 0.001, fetchImpl },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Firecrawl Alexandria failed (500)");
    expect((error as Error).message).not.toContain("fc_secret");
    expect((error as Error).message).not.toContain("provider secret body");
  });
});

describe("alexandriaXSearch", () => {
  it("maps the Fiber AI x/search capability, returns tweets and cursor, and uses an env-overridable provider", async () => {
    const { calls, fetchImpl } = fakeFetch(okPayload());
    let seenCall: PaidCall | undefined;
    const gate: PaidCallGate = async (call, work) => {
      seenCall = call;
      return (await work()).value;
    };
    const env = {
      FIRECRAWL_API_KEY: "fc_secret",
      FIRECRAWL_CREDIT_USD: "0.001",
      FIRECRAWL_X_PROVIDER: "scrapecreators",
      FIRECRAWL_X_CAPABILITY: "x/keyword-search",
    };
    const result = await alexandriaXSearch("social listening", {
      cursor: "cur-1",
      env,
      gate,
      fetchImpl,
      context: { workspaceId: "ws-1", sourceKey: "x" },
    });
    expect(result).toMatchObject({
      provider: "scrapecreators",
      capability: "x/keyword-search",
      cursor: "next-1",
      creditsCost: 12,
      records: [tweet("123")],
    });
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body.alexandria[0]).toMatchObject({
      provider: "scrapecreators",
      capability: "x/keyword-search",
      options: { query: "social listening", cursor: "cur-1" },
    });
    expect(seenCall).toMatchObject({
      provider: "firecrawl",
      action: "x_search",
      estimateUsd: X_ALEXANDRIA_ESTIMATED_CREDITS * 0.001,
    });
  });

  it("uses the conservative credit fallback when FIRECRAWL_CREDIT_USD is absent", async () => {
    const { fetchImpl } = fakeFetch(okPayload());
    let seenCall: PaidCall | undefined;
    const gate: PaidCallGate = async (call, work) => {
      seenCall = call;
      return (await work()).value;
    };
    await alexandriaXSearch("q", { env: { FIRECRAWL_API_KEY: "fc_secret" }, gate, fetchImpl });
    expect(seenCall?.estimateUsd).toBeCloseTo(20 * FALLBACK_FIRECRAWL_CREDIT_USD);
  });

  it("accepts live-shaped numeric records counts and camelCase nextCursor", async () => {
    const live = fakeFetch({
      success: true,
      scrape_id: "scrape-live",
      data: {
        alexandria: [
          {
            provider: "fiber-ai",
            capability: "x/search",
            creditsCost: 20,
            records: 20,
            data: { output: { tweets: [tweet("9")], nextCursor: "nc-1" }, advice: null },
          },
        ],
        creditsCost: 20,
      },
    });
    const result = await alexandriaXSearch("q", {
      env: { FIRECRAWL_API_KEY: "k" },
      fetchImpl: live.fetchImpl,
    });
    expect(result.records.map(row => row.id)).toEqual(["9"]);
    expect(result.cursor).toBe("nc-1");
  });

  it("accepts tweets nested directly under data.tweets or item.records", async () => {
    const direct = fakeFetch({
      success: true,
      data: {
        alexandria: [{ provider: "fiber-ai", capability: "x/search", creditsCost: 1, data: { tweets: [tweet("1")], cursor: "c" } }],
        creditsCost: 1,
      },
    });
    const r1 = await alexandriaXSearch("q", { env: { FIRECRAWL_API_KEY: "k" }, fetchImpl: direct.fetchImpl });
    expect(r1.records.map(r => r.id)).toEqual(["1"]);
    expect(r1.cursor).toBe("c");

    const viaRecords = fakeFetch({
      success: true,
      data: {
        alexandria: [{ provider: "fiber-ai", capability: "x/search", creditsCost: 1, data: {}, records: [tweet("2")] }],
      },
    });
    const r2 = await alexandriaXSearch("q", { env: { FIRECRAWL_API_KEY: "k" }, fetchImpl: viaRecords.fetchImpl });
    expect(r2.records.map(r => r.id)).toEqual(["2"]);
    expect(r2.cursor).toBeNull();
  });

  it("fails closed on an invalid X result shape without leaking provider error text", async () => {
    const malformed = fakeFetch({
      success: true,
      data: { alexandria: [{ provider: "fiber-ai", capability: "x/search", creditsCost: 1, data: { output: { tweets: [{ bogus: true }, "nope"] } } }] },
    });
    await expect(alexandriaXSearch("q", { env: { FIRECRAWL_API_KEY: "k" }, fetchImpl: malformed.fetchImpl }))
      .rejects.toThrow(ALEXANDRIA_SHAPE_ERROR);

    const missing = fakeFetch({
      success: true,
      data: { alexandria: [{ provider: "fiber-ai", capability: "x/search", creditsCost: 1, data: { output: {} } }] },
    });
    await expect(alexandriaXSearch("q", { env: { FIRECRAWL_API_KEY: "k" }, fetchImpl: missing.fetchImpl }))
      .rejects.toThrow(ALEXANDRIA_SHAPE_ERROR);

    const providerError = fakeFetch({
      success: true,
      data: { alexandria: [{ provider: "fiber-ai", capability: "x/search", creditsCost: 0, data: null, error: "upstream raw body" }] },
    });
    const error = await alexandriaXSearch("q", { env: { FIRECRAWL_API_KEY: "k" }, fetchImpl: providerError.fetchImpl })
      .catch((e: unknown) => e);
    expect((error as Error).message).toBe("Firecrawl Alexandria X search failed");
    expect((error as Error).message).not.toContain("upstream raw body");
  });

  it("rejects a blank query before any network call", async () => {
    const { calls, fetchImpl } = fakeFetch(okPayload());
    await expect(alexandriaXSearch("   ", { env: { FIRECRAWL_API_KEY: "k" }, fetchImpl }))
      .rejects.toThrow("query");
    expect(calls).toHaveLength(0);
  });
});
