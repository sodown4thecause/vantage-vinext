import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertDataForSeoBudget,
  recordDataForSeoUsage,
  resolveDataForSeoDailyCapUsd,
  type DataForSeoUsageEvent,
} from "@/lib/dataforseo/usage";

const query = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", async () => {
  const { drizzle } = await import("drizzle-orm/neon-http");
  const client = drizzle(query as never);
  return { getDb: () => client };
});

const WS = "11111111-1111-4111-8111-111111111111";
const CAP_MESSAGE = "VANTAGE_DATAFORSEO_DAILY_CAP_USD must be a positive number";

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
});

describe("resolveDataForSeoDailyCapUsd", () => {
  it.each([undefined, "", "   ", "0", "-1", "abc", "NaN", "Infinity"])(
    "throws for invalid cap value %j",
    (value) => {
      const env =
        value === undefined
          ? {}
          : { VANTAGE_DATAFORSEO_DAILY_CAP_USD: value };
      expect(() => resolveDataForSeoDailyCapUsd(env)).toThrow(CAP_MESSAGE);
    },
  );

  it("returns a positive finite number", () => {
    expect(
      resolveDataForSeoDailyCapUsd({ VANTAGE_DATAFORSEO_DAILY_CAP_USD: "2.5" }),
    ).toBe(2.5);
    expect(
      resolveDataForSeoDailyCapUsd({
        VANTAGE_DATAFORSEO_DAILY_CAP_USD: " 3 ",
      }),
    ).toBe(3);
  });
});

describe("assertDataForSeoBudget", () => {
  it("fails closed before reading spent usage when the cap is invalid", async () => {
    const spentTodayUsd = vi.fn();

    await expect(
      assertDataForSeoBudget(WS, 0.05, { env: {}, spentTodayUsd }),
    ).rejects.toThrow(CAP_MESSAGE);
    expect(spentTodayUsd).not.toHaveBeenCalled();
  });

  it("throws when spent plus estimate exceeds the cap without calling provider or record", async () => {
    const spentTodayUsd = vi.fn(async () => 0.96);
    const provider = vi.fn();
    const record = vi.fn();

    await expect(
      assertDataForSeoBudget(WS, 0.05, {
        env: { VANTAGE_DATAFORSEO_DAILY_CAP_USD: "1" },
        spentTodayUsd,
        record,
      }),
    ).rejects.toThrow("DataForSEO daily cap exceeded");

    expect(spentTodayUsd).toHaveBeenCalledWith(WS);
    expect(provider).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("passes when spent plus estimate is within the cap", async () => {
    const spentTodayUsd = vi.fn(async () => 0.95);

    await expect(
      assertDataForSeoBudget(WS, 0.05, {
        env: { VANTAGE_DATAFORSEO_DAILY_CAP_USD: "1" },
        spentTodayUsd,
      }),
    ).resolves.toBeUndefined();
    expect(spentTodayUsd).toHaveBeenCalledWith(WS);
  });

  it("fails closed when the atomic reservation returns no row or an invalid committed total", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await expect(
      assertDataForSeoBudget(WS, 0.05, {
        env: { VANTAGE_DATAFORSEO_DAILY_CAP_USD: "1" },
        now: () => new Date("2026-12-17T12:00:00.000Z"),
      }),
    ).rejects.toThrow("DataForSEO daily cap exceeded");

    query.mockResolvedValueOnce({
      rows: [{ id: "budget-row", committedUsd: "NaN" }],
    });
    await expect(
      assertDataForSeoBudget(WS, 0.05, {
        env: { VANTAGE_DATAFORSEO_DAILY_CAP_USD: "1" },
        now: () => new Date("2026-12-17T12:00:00.000Z"),
      }),
    ).rejects.toThrow("DataForSEO daily cap exceeded");
  });

  it("atomically reserves the estimate in a per-workspace/day budget row", async () => {
    query.mockResolvedValueOnce({
      rows: [{ id: "budget-row", committedUsd: 0.17 }],
    });

    const reservation = await assertDataForSeoBudget(WS, 0.05, {
      env: { VANTAGE_DATAFORSEO_DAILY_CAP_USD: "1" },
      now: () => new Date("2026-12-17T12:00:00.000Z"),
    });

    expect(reservation).toEqual({ id: "budget-row", committedUsd: 0.17 });
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toMatch(/insert into "usage_events"/i);
    expect(sql).toMatch(/on conflict \("id"\) do update/i);
    expect(sql).toContain("committedUsd");
    expect(sql).toMatch(/returning/i);
    expect(params).toEqual(
      expect.arrayContaining([
        WS,
        "dataforseo.budget",
        "dataforseo.usage",
        "2026-12-17T00:00:00.000Z",
        0.05,
        1,
      ]),
    );
  });

  it("rejects an estimate larger than the whole daily cap without querying", async () => {
    await expect(
      assertDataForSeoBudget(WS, 1.5, {
        env: { VANTAGE_DATAFORSEO_DAILY_CAP_USD: "1" },
        now: () => new Date("2026-12-17T12:00:00.000Z"),
      }),
    ).rejects.toThrow("DataForSEO daily cap exceeded");
    expect(query).not.toHaveBeenCalled();
  });
});

describe("recordDataForSeoUsage", () => {
  it("records the provider, capability, estimate, and cost through the injectable record", async () => {
    const record = vi.fn(async (_event: DataForSeoUsageEvent) => {});

    await recordDataForSeoUsage(
      WS,
      { capability: "serp_snapshot", estimateUsd: 0.05, costUsd: 0.04 },
      { record },
    );

    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      workspaceId: WS,
      kind: "dataforseo.usage",
      meta: {
        provider: "dataforseo",
        capability: "serp_snapshot",
        estimateUsd: 0.05,
        costUsd: 0.04,
      },
    });
  });

  it("inserts a dataforseo.usage event into usage_events by default", async () => {
    await recordDataForSeoUsage(WS, {
      capability: "keyword_volume",
      estimateUsd: 0.05,
      costUsd: 0.05,
    });

    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]![0]).toMatch(/insert into "provider_usage"/);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toMatch(/insert into "usage_events"/);
    expect(params).toEqual(
      expect.arrayContaining([
        WS,
        "dataforseo.usage",
        JSON.stringify({
          provider: "dataforseo",
          capability: "keyword_volume",
          estimateUsd: 0.05,
          costUsd: 0.05,
        }),
      ]),
    );
  });

  it("counts an unknown cost against the cap without billing the customer for it", async () => {
    await recordDataForSeoUsage(WS, { capability: "ai_answer_chatgpt", estimateUsd: 0.05, costUsd: 0.05, estimated: true });
    expect(query.mock.calls.map(([sql]) => String(sql)).some((sql) => sql.includes("provider_usage"))).toBe(false);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("settles the reserved estimate to the actual cost before inserting the usage event", async () => {
    await recordDataForSeoUsage(
      WS,
      {
        capability: "keyword_volume",
        estimateUsd: 0.05,
        costUsd: 0.04,
        reservationId: "budget-row",
      },
    );

    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[2]![0]).toMatch(/insert into "provider_usage"/);
    const [updateSql, updateParams] = query.mock.calls[0]!;
    expect(updateSql).toMatch(/update "usage_events"/i);
    expect(updateSql).toContain("committedUsd");
    expect(updateParams[0]).toBeCloseTo(-0.01, 6);
    expect(updateParams).toEqual(
      expect.arrayContaining(["budget-row", WS, "dataforseo.budget"]),
    );
    const [insertSql] = query.mock.calls[1]!;
    expect(insertSql).toMatch(/insert into "usage_events"/);
  });
});
