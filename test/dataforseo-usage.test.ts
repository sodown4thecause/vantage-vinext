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

  it("fails closed when the stored spent sum is non-finite", async () => {
    query.mockResolvedValueOnce({ rows: [["NaN"]] });
    await expect(
      assertDataForSeoBudget(WS, 0.05, {
        env: { VANTAGE_DATAFORSEO_DAILY_CAP_USD: "1" },
        now: () => new Date("2026-12-17T12:00:00.000Z"),
      }),
    ).rejects.toThrow("DataForSEO daily cap exceeded");

    query.mockResolvedValueOnce({ rows: [["Infinity"]] });
    await expect(
      assertDataForSeoBudget(WS, 0.05, {
        env: { VANTAGE_DATAFORSEO_DAILY_CAP_USD: "1" },
        now: () => new Date("2026-12-17T12:00:00.000Z"),
      }),
    ).rejects.toThrow("DataForSEO daily cap exceeded");
  });

  it("sums today's workspace usage_events costUsd by default", async () => {
    query.mockResolvedValueOnce({ rows: [["0.12"]] });

    await expect(
      assertDataForSeoBudget(WS, 0.05, {
        env: { VANTAGE_DATAFORSEO_DAILY_CAP_USD: "1" },
        now: () => new Date("2026-12-17T12:00:00.000Z"),
      }),
    ).resolves.toBeUndefined();

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toMatch(/from "usage_events"/);
    expect(sql).toContain("costUsd");
    expect(sql).toMatch(/sum\(/);
    expect(params).toEqual([
      WS,
      "dataforseo.usage",
      "2026-12-17T00:00:00.000Z",
    ]);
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

    expect(query).toHaveBeenCalledTimes(1);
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
});
