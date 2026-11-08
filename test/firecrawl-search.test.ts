import { describe, expect, it, vi } from "vitest";
import { estimateSearchCredits, firecrawlSearch, firecrawlTbs } from "@/lib/firecrawl/search";
import { PaidCallDeniedError, type PaidCallGate } from "@/lib/providers/paid-call";

type CapturedCall = { url: string; init?: RequestInit };

function fakeFetch(payload: unknown, status = 200) {
  const calls: CapturedCall[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof payload === "string" ? payload : JSON.stringify(payload), { status });
  });
  return { calls, fetchImpl };
}

const okPayload = {
  success: true,
  creditsUsed: 4,
  data: {
    web: [
      { url: "https://news.ycombinator.com/item?id=1", title: "HN thread", description: "snippet one", date: "2026-11-01" },
      { url: "https://stackoverflow.com/q/2", title: 42, description: null },
      { title: "no url row — dropped" },
    ],
  },
};

const baseOpts = { limit: 10, apiKey: "fc_test", creditUsd: 0.001 };

describe("firecrawlSearch", () => {
  it("POSTs /v2/search with sources:[web], tbs lookback and includeDomains", async () => {
    const { calls, fetchImpl } = fakeFetch(okPayload);
    const result = await firecrawlSearch("social listening", {
      ...baseOpts, tbs: "qdr:w", includeDomains: ["news.ycombinator.com"], fetchImpl,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.firecrawl.dev/v2/search");
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body).toEqual({ query: "social listening", limit: 10, sources: ["web"], highlights: false,
      tbs: "qdr:w", includeDomains: ["news.ycombinator.com"] });
    expect(calls[0]?.init?.method).toBe("POST");
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer fc_test");
    expect(result.hits).toEqual([
      { url: "https://news.ycombinator.com/item?id=1", title: "HN thread", snippet: "snippet one", date: "2026-11-01" },
      { url: "https://stackoverflow.com/q/2", title: "", snippet: "" },
    ]);
  });

  it("clamps the limit to 20 and never sends both domain filters", async () => {
    const { calls, fetchImpl } = fakeFetch(okPayload);
    await firecrawlSearch("q", { ...baseOpts, limit: 50, includeDomains: ["dev.to"],
      excludeDomains: ["reddit.com"], fetchImpl });
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body.limit).toBe(20);
    expect(body.includeDomains).toEqual(["dev.to"]);
    expect(body.excludeDomains).toBeUndefined();
  });

  it("settles creditsUsed into costUsd at the configured conversion", async () => {
    const { fetchImpl } = fakeFetch(okPayload);
    const { usage } = await firecrawlSearch("q", { ...baseOpts, fetchImpl });
    expect(usage.estimatedCredits).toBe(2); // 2 credits per 10 results
    expect(usage.creditsUsed).toBe(4);
    expect(usage.estimatedUsd).toBeCloseTo(0.002);
    expect(usage.costUsd).toBeCloseTo(0.004);
  });

  it("reports null actuals when the provider omits creditsUsed", async () => {
    const { fetchImpl } = fakeFetch({ success: true, data: { web: [] } });
    const { usage } = await firecrawlSearch("q", { ...baseOpts, fetchImpl });
    expect(usage.creditsUsed).toBeNull();
    expect(usage.costUsd).toBeNull();
  });

  it("rejects HTTP failures and malformed payloads", async () => {
    const server = fakeFetch("nope", 500);
    await expect(firecrawlSearch("q", { ...baseOpts, fetchImpl: server.fetchImpl }))
      .rejects.toThrow("Firecrawl search failed (500)");
    const invalid = fakeFetch({ success: false });
    await expect(firecrawlSearch("q", { ...baseOpts, fetchImpl: invalid.fetchImpl }))
      .rejects.toThrow("Invalid Firecrawl search response");
    const notJson = fakeFetch("not json");
    await expect(firecrawlSearch("q", { ...baseOpts, fetchImpl: notJson.fetchImpl }))
      .rejects.toThrow("Invalid Firecrawl search response");
  });

  it("requires an API key and a positive credit conversion", async () => {
    const { fetchImpl } = fakeFetch(okPayload);
    await expect(firecrawlSearch("q", { ...baseOpts, apiKey: " ", fetchImpl }))
      .rejects.toThrow("FIRECRAWL_API_KEY is not configured");
    await expect(firecrawlSearch("q", { ...baseOpts, creditUsd: 0, fetchImpl }))
      .rejects.toThrow("FIRECRAWL_CREDIT_USD");
  });

  it("slots a paid-call gate in without an API change; denials are terminal", async () => {
    const { calls, fetchImpl } = fakeFetch(okPayload);
    const seen: unknown[] = [];
    const gate: PaidCallGate = async (call, work) => {
      seen.push(call);
      return (await work()).value;
    };
    await firecrawlSearch("q", { ...baseOpts, fetchImpl, gate, context: { workspaceId: "ws", sourceKey: "src" } });
    expect(seen[0]).toMatchObject({ provider: "firecrawl", action: "search", estimateUsd: 0.002,
      context: { workspaceId: "ws", sourceKey: "src" } });
    expect(calls).toHaveLength(1);

    const denied = fakeFetch(okPayload);
    const denying: PaidCallGate = async () => { throw new PaidCallDeniedError("daily budget exhausted", "firecrawl"); };
    await expect(firecrawlSearch("q", { ...baseOpts, fetchImpl: denied.fetchImpl, gate: denying }))
      .rejects.toThrow(PaidCallDeniedError);
    expect(denied.calls).toHaveLength(0); // no network once the gate denies
  });
});

describe("cost model + tbs lookback", () => {
  it("keeps the 2-credits-per-10-results model", () => {
    expect(estimateSearchCredits(1)).toBe(2);
    expect(estimateSearchCredits(10)).toBe(2);
    expect(estimateSearchCredits(11)).toBe(4);
    expect(estimateSearchCredits(20)).toBe(4);
  });

  it("maps lookback hours onto Firecrawl's tbs filter", () => {
    expect(firecrawlTbs(1)).toBe("qdr:d");
    expect(firecrawlTbs(24)).toBe("qdr:d");
    expect(firecrawlTbs(25)).toBe("qdr:w");
    expect(firecrawlTbs(168)).toBe("qdr:w");
    expect(firecrawlTbs(169)).toBe("qdr:m");
  });
});
