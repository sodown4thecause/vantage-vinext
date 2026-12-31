import { describe, expect, it, vi } from "vitest";
import { exaSearch, EXA_SEARCH_MAX_USD } from "@/lib/exa/client";
import type { PaidCallGate } from "@/lib/providers/paid-call";

const env = { TREG_TOKEN: "treg_secret" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("exaSearch", () => {
  it("searches through treg under a price cap and settles Exa's own cost", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return json({ results: [
        { url: "https://ahrefs.com/a", title: "A", highlights: ["one", "two"], publishedDate: "2026-11-01T00:00:00.000Z" },
        { title: "no address" },
      ], costDollars: { total: 0.007 } });
    });
    let seen: unknown;
    const gate: PaidCallGate = async (call, work) => {
      const outcome = await work();
      seen = [call.provider, call.action, call.estimateUsd, outcome.costUsd];
      return outcome.value;
    };
    const result = await exaSearch("x study", { env, internal: true, fetchImpl, gate, includeDomains: ["ahrefs.com"], since: "2026-01-01" });
    expect(calls[0]?.url).toBe("https://treg.to/call/exa.web.search");
    expect(new Headers(calls[0]?.init?.headers).get("X-Treg-Route-Max-Cost")).toBe(String(EXA_SEARCH_MAX_USD));
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      query: "x study", numResults: 10, type: "auto", contents: { highlights: true },
      includeDomains: ["ahrefs.com"], startPublishedDate: "2026-01-01T00:00:00.000Z",
    });
    expect(result).toEqual({ hits: [{ url: "https://ahrefs.com/a", title: "A", snippet: "one two", date: "2026-11-01T00:00:00.000Z", position: 1 }], yes: {} });
    expect(seen).toEqual(["treg", "exa_search", EXA_SEARCH_MAX_USD, 0.007]);
  });

  it("asks yes/no questions of the results and leaves out refusals and bad numbers", async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return json({ results: [], decisions: { answers: {
        disputes: { type: "noul", noul: 0.91 }, other: { type: "refusal" }, odd: { type: "noul", noul: 7 },
      } } });
    };
    const result = await exaSearch("x", { env, internal: true, fetchImpl, ask: { disputes: "Do they disagree?", other: "?", odd: "?" } });
    expect(body.decisions).toEqual({ questions: {
      disputes: { type: "noul", instructions: "Do they disagree?" },
      other: { type: "noul", instructions: "?" }, odd: { type: "noul", instructions: "?" },
    } });
    expect(result.yes).toEqual({ disputes: 0.91 });
  });

  it("fails without a key, on a bad shape and on an error, without echoing the provider", async () => {
    await expect(exaSearch("x", { env: {}, internal: true, fetchImpl: vi.fn() })).rejects.toThrow("TREG_TOKEN is not configured");
    await expect(exaSearch("x", { env, internal: true, fetchImpl: async () => json({ nope: 1 }) })).rejects.toThrow("Invalid Exa response");
    await expect(exaSearch("x", { env, internal: true, fetchImpl: async () => json({ error: "treg_secret" }, 500) })).rejects.toThrow(/^treg call failed \(500\)$/);
  });
});
