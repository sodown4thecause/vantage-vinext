import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { anyapiXSearch } from "@/lib/anyapi/client";
import { runUsageBilling, type UnbilledUsage } from "@/lib/billing/usage-events";
import type { ProviderUsage, UsageLine } from "@/lib/billing/provider-usage";
import { UsageSummary } from "@/components/usage/usage-summary";
import { createDailyCapGate, type SpendStore } from "@/lib/jobs/spend-cap";
import { isPaidCallDenied } from "@/lib/providers/paid-call";
import { createTregClient, INTERNAL_CUSTOMER, tregPaidCall } from "@/lib/treg/client";
import { reconcileTreg } from "@/lib/treg/reconcile";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const env = { TREG_TOKEN: "treg_secret" };
const reply = (body: unknown, headers: Record<string, string> = {}, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
const headersOf = (fetcher: ReturnType<typeof vi.fn>) => new Headers((fetcher.mock.calls[0]![1] as RequestInit).headers);
const call = { endpoint: "exa.web.search", body: {}, action: "exa_search", maxUsd: 0.01, costOf: () => 0.007 };

afterEach(() => vi.restoreAllMocks());

describe("treg calls name the customer", () => {
  it("tags the call with the workspace and the feature, and records what it cost", async () => {
    const saved: ProviderUsage[] = [];
    const fetchImpl = vi.fn(async () => reply({ ok: 1 }, { "X-Treg-Call-Id": "call_1", "X-Treg-Cost-Micro": "7000" }));
    await tregPaidCall(call, { env, fetchImpl, context: { workspaceId: WORKSPACE, sourceKey: "s" }, record: async (row) => void saved.push(row) });
    expect(headersOf(fetchImpl).get("X-Treg-Meta")).toBe(`customer=${WORKSPACE}, feature=exa_search`);
    expect(saved).toEqual([{
      id: "call_1", workspaceId: WORKSPACE, via: "treg", provider: "exa", feature: "exa_search", costMicro: 7000, chargedMicro: 7000,
    }]);
  });

  it("records the provider's own price when treg used our key and charged nothing", async () => {
    const saved: ProviderUsage[] = [];
    const fetchImpl = vi.fn(async () => reply({}, { "X-Treg-Call-Id": "call_2" }));
    await tregPaidCall(call, { env, fetchImpl, context: { workspaceId: WORKSPACE, sourceKey: "s" }, record: async (row) => void saved.push(row) });
    expect(saved[0]).toMatchObject({ costMicro: 7000, chargedMicro: null });
  });

  it("settles a free call at zero, but leaves an unknown price on its estimate", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const outcome = async (costOf: () => number | undefined) => {
      let seen: unknown;
      await tregPaidCall({ ...call, costOf }, {
        env, internal: true, fetchImpl: async () => reply({}, { "X-Treg-Cost-Micro": "0" }),
        gate: async (_paid, work) => { const done = await work(); seen = done.costUsd; return done.value; },
      });
      return seen;
    };
    expect(await outcome(() => 0)).toBe(0);
    expect(await outcome(() => undefined)).toBeUndefined();
  });

  it("stops waiting when the caller gives up", async () => {
    const caller = new AbortController();
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      caller.abort(new Error("caller left"));
      init?.signal?.throwIfAborted();
      return reply({});
    });
    await expect(tregPaidCall(call, { env, internal: true, fetchImpl, signal: caller.signal, record: async () => { throw new Error("must not get here"); } })).rejects.toThrow("caller left");
    expect((fetchImpl.mock.calls[0]![1]!.signal as AbortSignal).aborted).toBe(true);
  });

  it("refuses a call that names neither a customer nor internal work", async () => {
    const fetchImpl = vi.fn();
    await expect(tregPaidCall(call, { env, fetchImpl })).rejects.toThrow("needs a customer");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("tags shared research as internal, with no workspace on the record", async () => {
    const saved: ProviderUsage[] = [];
    const fetchImpl = vi.fn(async () => reply({}, { "X-Treg-Call-Id": "call_3" }));
    await tregPaidCall(call, { env, fetchImpl, internal: true, record: async (row) => void saved.push(row) });
    expect(headersOf(fetchImpl).get("X-Treg-Meta")).toBe(`customer=${INTERNAL_CUSTOMER}, feature=exa_search`);
    expect(saved[0]!.workspaceId).toBeNull();
  });

  it("uses a redirect mode Workers accept, and follows none", async () => {
    const fetchImpl = vi.fn(async () => reply("", { location: "https://evil.example" }, 302));
    await expect(tregPaidCall(call, { env, fetchImpl, internal: true })).rejects.toThrow("treg call failed (302)");
    expect((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe("manual");
  });

  it("refuses a tag treg would reject, before sending", async () => {
    const fetcher = vi.fn();
    const send = createTregClient({ token: "t", fetcher });
    await expect(send({ endpoint: "a.b", body: {}, maxCostUsd: 0.01, idempotencyKey: "k", customer: "me@example.com", feature: "x" })).rejects.toThrow("tag");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("logs a charged call that came back with no id", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await tregPaidCall(call, { env, internal: true, fetchImpl: vi.fn(async () => reply({})), record: async () => {} });
    expect(log).toHaveBeenCalledWith("provider_usage_not_recorded", expect.objectContaining({ id: null, feature: "exa_search" }));
  });

  it("still returns the answer when the usage record cannot be saved", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => reply({ ok: 1 }, { "X-Treg-Call-Id": "call_4" }));
    await expect(tregPaidCall(call, {
      env, fetchImpl, internal: true, record: async () => { throw new Error("db secret"); },
    })).resolves.toEqual({ ok: 1 });
    expect(JSON.stringify(log.mock.calls)).toContain("call_4");
    expect(JSON.stringify(log.mock.calls)).not.toContain("db secret");
  });

  it("records a charged call even when its answer is unreadable", async () => {
    const saved: ProviderUsage[] = [];
    const fetchImpl = vi.fn(async () => reply("<html>", { "X-Treg-Call-Id": "call_5", "X-Treg-Cost-Micro": "900" }));
    await expect(tregPaidCall(call, { env, fetchImpl, internal: true, record: async (row) => void saved.push(row) })).rejects.toThrow("treg");
    expect(saved[0]).toMatchObject({ id: "call_5", costMicro: 900 });
  });
});

describe("treg refusals", () => {
  it.each(["tag_blocked", "tag_spend_cap_reached"])("treats %s as the customer's own cap", async (code) => {
    const fetchImpl = vi.fn(async () => reply({ error: code }, { "X-Treg-Error": "1", "X-Treg-Error-Code": code }, 429));
    const error = await tregPaidCall(call, { env, fetchImpl, internal: true }).catch((e: unknown) => e);
    expect(isPaidCallDenied(error)).toBe(true);
  });

  it("never passes on our own account problems, but logs which one it was", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => reply({ error: "insufficient_balance", balance: 1.23, url: "https://treg.to/topup" }, { "X-Treg-Error": "1", "X-Treg-Error-Code": "insufficient_balance" }, 402));
    const error = await tregPaidCall(call, { env, fetchImpl, internal: true }).catch((e: unknown) => e) as Error;
    expect(error.message).toBe("treg call failed (402)");
    expect(isPaidCallDenied(error)).toBe(false);
    expect(JSON.stringify(log.mock.calls)).toContain("insufficient_balance");
    expect(JSON.stringify(log.mock.calls)).not.toContain("1.23");
  });

  it("does not trust a provider that imitates treg's cap refusal", async () => {
    const fetchImpl = vi.fn(async () => reply({}, { "X-Treg-Error-Code": "tag_blocked" }, 403));
    const error = await tregPaidCall(call, { env, fetchImpl, internal: true }).catch((e: unknown) => e);
    expect(isPaidCallDenied(error)).toBe(false);
  });
});

describe("X through treg", () => {
  it("uses AnyAPI on treg when treg is set up, on the AnyAPI budget", async () => {
    const providers: string[] = [];
    const fetchImpl = vi.fn(async () => reply({ output: { found: true, data: { items: [{ id: "1", authorUsername: "a" }], nextCursor: null } }, costUsd: 0.00065 }));
    const { records } = await anyapiXSearch("q", {
      env: { ...env, ANYAPI_API_KEY: "direct" }, fetchImpl, context: { workspaceId: WORKSPACE, sourceKey: "x" },
      gate: async (paid, work) => { providers.push(paid.provider); return (await work()).value; },
      record: async () => {},
    });
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("https://treg.to/call/anyapi.x.search.posts");
    expect(headersOf(fetchImpl).get("X-Treg-Route-Max-Cost")).toBe("0.003");
    expect(records[0]).toMatchObject({ author: "a" });
    expect(providers).toEqual(["anyapi"]);
  });
});

describe("direct paid calls reach the same ledger", () => {
  const store = () => ({
    reserve: vi.fn(async () => "e1"), settle: vi.fn(async () => {}), denied: vi.fn(async () => {}), bill: vi.fn(async () => {}),
  }) satisfies SpendStore;
  const paid = { context: { workspaceId: WORKSPACE, sourceKey: "s" }, provider: "firecrawl", action: "search", estimateUsd: 0.01 };

  it("bills a settled direct call once, at its real cost", async () => {
    const spend = store();
    await createDailyCapGate(WORKSPACE, {}, spend).gate(paid, async () => ({ value: 1, costUsd: 0.004 }));
    expect(spend.bill).toHaveBeenCalledExactlyOnceWith("e1", { workspaceId: WORKSPACE, provider: "firecrawl", action: "search", estimateUsd: 0.01 }, 0.004);
  });

  it("does not bill a treg call twice, nor a failed call", async () => {
    const spend = store();
    const { gate } = createDailyCapGate(WORKSPACE, {}, spend);
    await gate(paid, async () => ({ value: 1, costUsd: 0.004, recorded: true }));
    await gate(paid, async () => { throw new Error("down"); }).catch(() => {});
    expect(spend.bill).not.toHaveBeenCalled();
    expect(spend.settle).toHaveBeenCalledTimes(1);
  });
});

describe("reconciling with treg", () => {
  const report = { rows: [{ value: WORKSPACE, charged_micro: 500, calls: 2 }, { value: "internal", charged_micro: 100, calls: 1 }], attributed_micro: 600, unattributed_micro: 0, total_micro: 600 };
  const fetcher = (usage: unknown) => vi.fn(async () => reply(usage as object)) as unknown as typeof fetch;

  it("passes when every charge is in our ledger", async () => {
    expect(await reconcileTreg({ token: "t", orgId: "7", days: 30, ledger: new Map([[WORKSPACE, 500], ["internal", 100]]), fetcher: fetcher(report) }))
      .toEqual({ ok: true, customers: 2, missingCustomers: 0, missingMicro: 0, unattributedMicro: 0 });
  });

  it("reports charges we never recorded, without naming the customer", async () => {
    const result = await reconcileTreg({ token: "t", orgId: "7", days: 30, ledger: new Map([[WORKSPACE, 200]]), fetcher: fetcher(report) });
    expect(result).toMatchObject({ ok: false, missingCustomers: 2, missingMicro: 400 });
    expect(JSON.stringify(result)).not.toContain(WORKSPACE);
  });

  it("fails when treg's own totals do not add up", async () => {
    expect((await reconcileTreg({ token: "t", orgId: "7", days: 30, ledger: new Map([[WORKSPACE, 500], ["internal", 100]]), fetcher: fetcher({ ...report, total_micro: 700 }) })).ok).toBe(false);
  });

  it("fails when the customers listed do not add up to what treg attributed", async () => {
    const short = { ...report, rows: report.rows.slice(0, 1) };
    expect((await reconcileTreg({ token: "t", orgId: "7", days: 30, ledger: new Map([[WORKSPACE, 500]]), fetcher: fetcher(short) })).ok).toBe(false);
  });

  it("rejects an unreadable report and an odd team id", async () => {
    await expect(reconcileTreg({ token: "t", orgId: "7", days: 30, ledger: new Map(), fetcher: fetcher({}) })).rejects.toThrow("Invalid treg usage report");
    await expect(reconcileTreg({ token: "t", orgId: "../x", days: 30, ledger: new Map(), fetcher: fetcher(report) })).rejects.toThrow("TREG_ORG_ID");
  });
});

describe("usage billing through Polar", () => {
  const on = { POLAR_USAGE_BILLING_ENABLED: "true", POLAR_ACCESS_TOKEN: "polar_secret", POLAR_USAGE_BILLING_START: "2027-02-01" };
  const row = (id: string): UnbilledUsage => ({ id, workspaceId: WORKSPACE, feature: "exa_search", provider: "exa", costMicro: 7000, createdAt: "2027-02-01T00:00:00.000Z" });
  const store = (rows: UnbilledUsage[]) => {
    const billed: string[] = [];
    return { billed, unbilled: vi.fn(async (limit: number) => rows.filter((item) => !billed.includes(item.id)).slice(0, limit)), markBilled: vi.fn(async (ids: string[]) => void billed.push(...ids)) };
  };

  it("does nothing unless it is switched on exactly", async () => {
    for (const flags of [{}, { ...on, POLAR_USAGE_BILLING_START: "" }, { ...on, POLAR_USAGE_BILLING_START: "soon" }, { ...on, POLAR_USAGE_BILLING_START: "0" }, { ...on, POLAR_USAGE_BILLING_START: "2027-02-30" }, { ...on, POLAR_USAGE_BILLING_ENABLED: "TRUE" }, { ...on, POLAR_ACCESS_TOKEN: " " }]) {
      const usage = store([row("a")]);
      const fetcher = vi.fn();
      expect(await runUsageBilling({ env: flags, store: usage, fetcher })).toEqual({ status: "off", sent: 0 });
      expect(fetcher).not.toHaveBeenCalled();
      expect(usage.unbilled).not.toHaveBeenCalled();
    }
  });

  it("sends each call once under its own id, to the sandbox by default", async () => {
    const usage = store([row("a"), row("b")]);
    const fetcher = vi.fn(async () => reply({ inserted: 2, duplicates: 0 }));
    expect(await runUsageBilling({ env: on, store: usage, fetcher })).toEqual({ status: "sent", sent: 2 });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://sandbox-api.polar.sh/v1/events/ingest");
    expect(JSON.parse(String(init.body)).events[0]).toEqual({
      name: "provider_usage", external_id: "a", external_customer_id: WORKSPACE, timestamp: "2027-02-01T00:00:00.000Z",
      metadata: { cost_micro: 7000, calls: 1, feature: "exa_search", provider: "exa" },
    });
    expect(usage.billed).toEqual(["a", "b"]);
    // Nothing used before billing was switched on is ever charged.
    expect(usage.unbilled).toHaveBeenCalledWith(100, new Date("2027-02-01T00:00:00.000Z"));
  });

  it("leaves usage unbilled when Polar refuses it, and hides Polar's reply", async () => {
    const usage = store([row("a")]);
    const error = await runUsageBilling({ env: on, store: usage, fetcher: vi.fn(async () => reply("polar_secret", {}, 422)) }).catch((e: Error) => e) as Error;
    expect(error.message).toBe("Polar usage events failed (422)");
    expect(usage.markBilled).not.toHaveBeenCalled();
  });
});

describe("usage page", () => {
  const render = (lines: UsageLine[] | null) => renderToStaticMarkup(createElement(UsageSummary, { lines, month: "February 2027" }));
  it("names each use in plain words and adds up the total", () => {
    const html = render([
      { feature: "ai_answer_chatgpt", provider: "dataforseo", calls: 3, costUsd: 0.12 },
      { feature: "reddit_search", provider: "crawl4ai", calls: 9, costUsd: 0.0034 },
    ]);
    for (const text of ["ChatGPT answer checks", "Reddit searches", "under $0.01", "$0.12", "February 2027", ">12<"]) expect(html).toContain(text);
  });
  it("says when nothing was used and when usage could not be read", () => {
    expect(render([])).toContain("No paid searches yet");
    expect(render(null)).toContain("could not be loaded");
  });
});

describe("0024 migration", () => {
  const sql = readFileSync("drizzle/pending/0024_provider_usage.sql", "utf8");
  it("stays unapplied and holds no search text", () => {
    expect(sql).toContain("PINNED UNAPPLIED");
    expect(sql).toContain('CREATE TABLE "provider_usage"');
    expect(sql).not.toMatch(/query|body|url/i);
  });
});
