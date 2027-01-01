import { describe, expect, it } from "vitest";

import { InMemoryConversationStore, InMemoryRunStore } from "@/lib/agents/store";
import { WATCHLIST_FIXTURE } from "@/lib/collectors/fixture-watchlist";
import { executeScan, WatchlistIncompleteError, type ScanJob } from "@/lib/jobs/scan";
import { assertSourcesAllowed, resolveWatchlist, type Watchlist } from "@/lib/jobs/watchlist";
import { ungatedPaidCall, type PaidCallGate } from "@/lib/providers/paid-call";

const NOW = new Date("2026-11-29T00:00:00.000Z");
const job: ScanJob = { runId: crypto.randomUUID(), workspaceId: crypto.randomUUID() };

const watchlist: Watchlist = {
  queries: ["go-to-market tool"],
  profile: { keywords: ["go-to-market", "dev tool"], competitorNames: [] },
  liveHours: 72,
  archivalDays: 30,
  maxItems: 20,
  sources: [{ collector: "fixture-watchlist", sourceId: "fixture", config: { limit: 20 } }],
};

const deps = (extra: Partial<Parameters<typeof executeScan>[1]> = {}) => ({
  loadWatchlist: async () => ({ ok: true as const, watchlist }),
  collectorDeps: { env: { NODE_ENV: "test" } },
  now: () => NOW,
  conversations: new InMemoryConversationStore(),
  runs: new InMemoryRunStore(),
  ...extra,
});

describe("watchlist resolution fails closed", () => {
  it("rejects a workspace with no context row or no topics", () => {
    expect(resolveWatchlist(null, { NODE_ENV: "test" })).toEqual({
      ok: false,
      problems: ["no_topics"],
    });
    expect(
      resolveWatchlist({ product: "x", audience: null, competitors: null, topics: [] }, { NODE_ENV: "test" }),
    ).toMatchObject({ ok: false });
  });

  it("has no runnable source in production without an explicit opt-in", () => {
    const resolution = resolveWatchlist(
      { product: "vantage", audience: "devs", competitors: [], topics: ["go-to-market"] },
      { NODE_ENV: "production" },
    );
    expect(resolution).toEqual({ ok: false, problems: ["no_approved_source"] });
  });

  it("resolves the free fixture source outside production and names it", () => {
    const resolution = resolveWatchlist(
      { product: "vantage", audience: "devs", competitors: ["ahrefs"], topics: ["go-to-market", "geo"] },
      { NODE_ENV: "test" },
    );
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.watchlist.sources.map((s) => s.collector)).toEqual(["fixture-watchlist"]);
    expect(resolution.watchlist.profile.competitorNames).toEqual(["ahrefs"]);
  });

  it("needs a real Firecrawl credit price, and never sends an empty forum search", () => {
    const sweep = (price: string) => {
      const resolution = resolveWatchlist(
        { product: "vantage", audience: null, competitors: [], topics: ['("AI")'] },
        { NODE_ENV: "production", CLIENT_ZERO_WORKSPACE_ID: job.workspaceId, TREG_TOKEN: "t", FIRECRAWL_API_KEY: "k", FIRECRAWL_CREDIT_USD: price },
        job.workspaceId,
      );
      return resolution.ok ? resolution.watchlist.sources.find((s) => s.collector === "firecrawl-forum-sweep") : undefined;
    };
    for (const price of ["0", "-1", "free", "Infinity"]) expect(sweep(price), price).toBeUndefined();
    const { queries } = sweep("0.001")!.config as { queries: string[] };
    expect(queries.every((query) => query.trim())).toBe(true);
  });

  it("rejects collectors and forum packages that are not on the allowlist", () => {
    expect(() => assertSourcesAllowed([{ collector: "shell", sourceId: "x", config: {} }])).toThrow(
      "unapproved_collector",
    );
    // Metered collectors are refused by name, not just silently unknown.
    expect(() =>
      assertSourcesAllowed([
        { collector: "firecrawl-forum-sweep", sourceId: "f", config: { packages: ["dev-forums"] } },
      ]),
    ).toThrow("paid_source_not_enabled");
    expect(() =>
      assertSourcesAllowed([{ collector: "fixture-watchlist", sourceId: "fixture", config: {} }]),
    ).not.toThrow();
    expect(() =>
      assertSourcesAllowed([
        { collector: "fixture-watchlist", sourceId: "fixture", config: { packages: ["some-new-package"] } },
      ]),
    ).toThrow("unapproved_package");
  });
});

describe("the executable scan path", () => {
  it("turns the fixture watchlist into one queue item per thread", async () => {
    const result = await executeScan(job, deps());

    expect(result.status).toBe("done");
    expect(result.capped).toBe(false);
    expect(result.costUsd).toBe("0");
    expect(result.read).toBe(WATCHLIST_FIXTURE.length);
    expect(result.picked).toBe(3);

    const queue = result.detail?.queue ?? [];
    expect(queue.map((item) => item.window)).toEqual(["live", "live", "archival"]);
    // One item per thread: the two permalinks for q8v2k1 collapsed.
    const reddit = queue.filter((item) => item.url.includes("/comments/q8v2k1/"));
    expect(reddit).toHaveLength(1);
    // Stale and undated threads are isolated, not queued.
    expect(result.detail?.isolated.map((entry) => entry.reason).sort()).toEqual([
      "duplicate",
      "stale",
      "unknown_timestamp",
    ]);
    expect(queue.every((item) => item.mocked && item.provider === "fixture")).toBe(true);
    expect(queue[0]?.postedAt).toBe(new Date(queue[0]!.postedAt).toISOString());
    expect(result.detail && "problemPlan" in result.detail).toBe(false);
    expect(result.detail?.problemFindings).toEqual(expect.any(String));
    expect(result.detail?.problemGroups).toEqual(expect.any(Array));
    for (const group of result.detail?.problemGroups ?? []) {
      expect(Object.keys(group).sort()).toEqual([
        "finding",
        "id",
        "outcome",
        "title",
      ]);
      expect(typeof group.id).toBe("string");
      expect(typeof group.title).toBe("string");
      expect(["lead", "research", "empty"]).toContain(group.outcome);
      expect(typeof group.finding).toBe("string");
    }
  });

  it("replays the same run without duplicating a thread", async () => {
    const shared = deps();
    const first = await executeScan(job, shared);
    const replay = await executeScan(job, shared);

    expect(first.picked).toBe(3);
    expect(replay.picked).toBe(3);
    expect(replay.detail?.queue.map((item) => item.url)).toEqual(
      first.detail?.queue.map((item) => item.url),
    );
  });

  it("fails loudly instead of recording an unconfigured scan as done", async () => {
    await expect(
      executeScan(job, deps({ loadWatchlist: async () => ({ ok: false, problems: ["no_topics"] }) })),
    ).rejects.toBeInstanceOf(WatchlistIncompleteError);

    await expect(
      executeScan(job, deps({ loadWatchlist: async () => ({ ok: false, problems: ["no_topics"] }) })),
    ).rejects.toThrow("watchlist_incomplete: no_topics");
  });

  it("refuses a metered source outright, whatever gate the caller passes", async () => {
    // This slice has no trusted spend gate, so a paid source is a configuration
    // error, not something an injected gate object can unlock.
    const paidWatchlist: Watchlist = {
      ...watchlist,
      sources: [
        { collector: "firecrawl-forum-sweep", sourceId: "forums", config: { queries: ["gtm"], packages: ["dev-forums"] } },
      ],
    };
    const passingGate: PaidCallGate = async (_call, work) => (await work()).value;

    for (const gate of [undefined, ungatedPaidCall, passingGate]) {
      await expect(
        executeScan(
          job,
          deps({
            loadWatchlist: async () => ({ ok: true as const, watchlist: paidWatchlist }),
            collectorDeps: { env: { NODE_ENV: "test" }, ...(gate ? { gate } : {}) },
          }),
        ),
      ).rejects.toThrow("watchlist_incomplete: paid_source_not_enabled");
    }
  });

  it("also refuses a paid source that arrives beside the free one", async () => {
    const mixed: Watchlist = {
      ...watchlist,
      sources: [
        ...watchlist.sources,
        { collector: "x", sourceId: "x", config: { query: "gtm" } },
      ],
    };
    await expect(
      executeScan(
        job,
        deps({ loadWatchlist: async () => ({ ok: true as const, watchlist: mixed }) }),
      ),
    ).rejects.toThrow("paid_source_not_enabled");
  });
});