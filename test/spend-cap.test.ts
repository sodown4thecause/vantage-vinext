import { afterAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { InMemoryConversationStore, InMemoryRunStore } from "@/lib/agents/store";
import { getDb } from "@/lib/db/client";
import { usageEvents, workspaces } from "@/lib/db/schema";
import { executeScan } from "@/lib/jobs/scan";
import { createDailyCapGate, neonSpendStore, type SpendStore } from "@/lib/jobs/spend-cap";
import { resolveWatchlist } from "@/lib/jobs/watchlist";
import { describeWithDb } from "./helpers/db";

const ID = "00000000-0000-4000-8000-000000000085";
const ENV = { CLIENT_ZERO_WORKSPACE_ID: ID, ANYAPI_API_KEY: "aa_test", TREG_TOKEN: "treg_test", NODE_ENV: "production" };
const ROW = { product: "vantage", audience: "devs", competitors: [], topics: ["mcp server"] };
const NOW = new Date("2026-12-24T12:00:00Z");

function memoryStore(): SpendStore & { calls: number[]; refused: number } {
  const store = {
    calls: [] as number[],
    refused: 0,
    async reserve(entry: { estimateUsd: number }, capUsd: number, capCalls: number) {
      const spent = store.calls.reduce((a, b) => a + b, 0);
      if (store.calls.length >= capCalls || spent + entry.estimateUsd > capUsd) return null;
      store.calls.push(entry.estimateUsd);
      return String(store.calls.length - 1);
    },
    async settle(id: string, costUsd: number) { store.calls[Number(id)] = costUsd; },
    async denied() { store.refused += 1; },
  };
  return store;
}

const anyapi = () => new Response(JSON.stringify({ costUsd: 0.0004, output: { found: true, data: { items: [{
  id: "123", url: "https://x.com/dev/status/123", text: "How do I debug an MCP server?",
  authorUsername: "dev", createdUtc: NOW.getTime() / 1000 - 3600,
}] } } }));

const scan = (store: SpendStore, fetchImpl: typeof fetch, env: Record<string, string> = ENV) => {
  const resolution = resolveWatchlist(ROW, env, ID);
  // These cases follow one paid call, so only the X source runs.
  if (resolution.ok) resolution.watchlist.sources = resolution.watchlist.sources.filter(s => s.collector === "x");
  return executeScan({ runId: crypto.randomUUID(), workspaceId: ID }, {
    loadWatchlist: async () => resolution,
    collectorDeps: { env, fetchImpl: fetchImpl as never },
    spendStore: store,
    now: () => NOW,
    conversations: new InMemoryConversationStore(),
    runs: new InMemoryRunStore(),
  });
};

describe("capped live scans", () => {
  it("gives live sources to the Client Zero workspace only", () => {
    const mine = resolveWatchlist(ROW, ENV, ID);
    expect(mine.ok && mine.watchlist.sources.map(s => s.collector)).toEqual(["reddit", "x"]);
    // AnyAPI pays for X only.
    const xOnly = resolveWatchlist(ROW, { ...ENV, TREG_TOKEN: "" }, ID);
    expect(xOnly.ok && xOnly.watchlist.sources.map(s => s.collector)).toEqual(["x"]);
    expect(resolveWatchlist(ROW, ENV, crypto.randomUUID())).toEqual({ ok: false, problems: ["no_approved_source"] });
  });

  it("queues a live X thread and records what it cost", async () => {
    const store = memoryStore();
    const result = await scan(store, vi.fn(async () => anyapi()));
    expect(result).toMatchObject({ status: "done", picked: 1, costUsd: "0.000400", capped: false });
    expect(store.calls).toEqual([0.0004]);
  });

  it("does not run a call that would break the cap, and records the refusal", async () => {
    const store = memoryStore();
    const fetchImpl = vi.fn(async () => anyapi());
    const result = await scan(store, fetchImpl, { ...ENV, SCAN_DAILY_CAP_USD: "0.001" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(store.refused).toBe(1);
    expect(result).toMatchObject({ status: "partial", picked: 0, capped: true });
  });
});

describeWithDb("daily cap in Neon", () => {
  let workspaceId = "";
  afterAll(async () => {
    if (workspaceId) await getDb().delete(workspaces).where(eq(workspaces.id, workspaceId));
  });

  it("settles real cost and refuses past the call cap", async () => {
    const [row] = await getDb().insert(workspaces)
      .values({ name: "cap", slug: `cap-${crypto.randomUUID().slice(0, 8)}` }).returning({ id: workspaces.id });
    workspaceId = row!.id;
    const cap = createDailyCapGate(workspaceId, { SCAN_DAILY_CALL_CAP: "1" }, neonSpendStore);
    const call = { context: { workspaceId, sourceKey: "x" }, provider: "anyapi", action: "x_search", estimateUsd: 0.003 };
    await cap.gate(call, async () => ({ value: 1, costUsd: 0.0004 }));
    await expect(cap.gate(call, async () => ({ value: 2 }))).rejects.toThrow("daily cap reached");
    const rows = await getDb().select().from(usageEvents).where(eq(usageEvents.workspaceId, workspaceId));
    expect(rows.map(r => r.kind).sort()).toEqual(["scan_budget", "scan_call", "scan_call_denied"]);
    expect(rows.find(r => r.kind === "scan_call")?.meta).toMatchObject({ costUsd: 0.0004 });
  });
});
