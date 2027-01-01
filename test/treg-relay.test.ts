import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderUsage } from "@/lib/billing/provider-usage";
import { askAiEngine } from "@/lib/dataforseo/ai-answers";
import { firecrawlSearch, hasFirecrawlApiKey } from "@/lib/firecrawl/search";
import { providerFetch } from "@/lib/treg/client";
import { isPaidCallDenied } from "@/lib/providers/paid-call";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const env = { TREG_TOKEN: "treg_secret" };
const URL_ = "https://api.firecrawl.dev/v2/search";
const sent = (mock: ReturnType<typeof vi.fn>) => {
  const [url, init] = mock.mock.calls[0] as [string, RequestInit];
  return { url, init, headers: new Headers(init.headers) };
};
const relay = (fetchImpl: typeof fetch, saved: ProviderUsage[] = []) => providerFetch({
  provider: "firecrawl", feature: "search", workspaceId: WORKSPACE, env, fetchImpl,
  costOf: (data) => (data as { cost?: number }).cost, record: async (row) => void saved.push(row),
});

afterEach(() => vi.restoreAllMocks());

describe("providers relayed through treg", () => {
  it("sends the same request to the same URL, tagged, without our provider key", async () => {
    const saved: ProviderUsage[] = [];
    const fetchImpl = vi.fn(async () => new Response('{"cost":0.002}', { headers: { "X-Treg-Call-Id": "c1" } }));
    const send = relay(fetchImpl as never, saved);
    const response = await send.fetch(URL_, { method: "POST", headers: { Authorization: "Bearer fc-key" }, body: '{"q":1}' });
    const call = sent(fetchImpl);
    expect(send.viaTreg).toBe(true);
    expect(call.url).toBe(`https://treg.to/call/${URL_}`);
    expect(call.init).toMatchObject({ method: "POST", body: '{"q":1}', redirect: "manual" });
    expect(call.headers.get("authorization")).toBeNull();
    expect(call.headers.get("X-Treg-Token")).toBe("treg_secret");
    expect(call.headers.get("X-Treg-Meta")).toBe(`customer=${WORKSPACE}, feature=search`);
    expect(await response.json()).toEqual({ cost: 0.002 });
    expect(saved).toEqual([{
      id: "c1", workspaceId: WORKSPACE, via: "treg", provider: "firecrawl", feature: "search", costMicro: 2000, chargedMicro: null,
    }]);
  });

  it("goes straight to the provider when treg is not set up", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}"));
    const send = providerFetch({ provider: "firecrawl", feature: "search", env: {}, fetchImpl, costOf: () => 1 });
    await send.fetch(URL_, { headers: { Authorization: "Bearer fc-key" } });
    expect(send.viaTreg).toBe(false);
    expect(sent(fetchImpl).url).toBe(URL_);
    expect(sent(fetchImpl).headers.get("authorization")).toBe("Bearer fc-key");
  });

  it("refuses a relayed call that names no customer", () => {
    expect(() => providerFetch({ provider: "firecrawl", feature: "search", env, costOf: () => 1 })).toThrow("needs a customer");
  });

  it("keeps the status of a failure but not its body, and saves nothing", async () => {
    const saved: ProviderUsage[] = [];
    const response = await relay((async () => new Response("secret detail", { status: 502 })) as never, saved).fetch(URL_);
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("");
    expect(saved).toEqual([]);
  });

  it("reports a customer's treg cap as a refusal", async () => {
    const capped = async () => new Response("{}", { status: 402, headers: { "X-Treg-Error": "1", "X-Treg-Error-Code": "tag_spend_cap_reached" } });
    const error = await relay(capped as never).fetch(URL_).catch((caught: unknown) => caught);
    expect(isPaidCallDenied(error)).toBe(true);
  });

  it("does not count a refused DataForSEO call as sent", async () => {
    const capped = async () => new Response("{}", { status: 402, headers: { "X-Treg-Error": "1", "X-Treg-Error-Code": "tag_spend_cap_reached" } });
    const error = await askAiEngine({ engine: "chatgpt", prompt: "best tool?", country: null }, { env, fetchImpl: capped, workspaceId: WORKSPACE }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ sent: false });
  });

  it("runs a Firecrawl search with only the treg token", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { web: [] }, creditsUsed: 2 })));
    expect(hasFirecrawlApiKey(env)).toBe(true);
    const result = await firecrawlSearch("q", { limit: 5, env: { ...env, FIRECRAWL_CREDIT_USD: "0.001" }, fetchImpl, context: { workspaceId: WORKSPACE, sourceKey: "firecrawl" } });
    expect(result.hits).toEqual([]);
    expect(sent(fetchImpl).url).toBe(`https://treg.to/call/${URL_}`);
  });

  it("asks an AI engine with only the treg token", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 400 }));
    await askAiEngine({ engine: "chatgpt", prompt: "best tool?", country: "US" } as never, { env, fetchImpl, workspaceId: WORKSPACE }).catch(() => {});
    expect(sent(fetchImpl).url).toMatch(/^https:\/\/treg\.to\/call\/https:\/\/api\.dataforseo\.com\/v3\/ai_optimization\//);
    expect(sent(fetchImpl).headers.get("X-Treg-Meta")).toMatch(new RegExp(`customer=${WORKSPACE}, feature=ai_answer_`));
  });
});
