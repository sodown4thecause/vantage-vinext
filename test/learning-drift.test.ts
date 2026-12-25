import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import drift from "../functions/learningdrift";

const sql = vi.hoisted(() => vi.fn());
vi.mock("@neondatabase/serverless", () => ({ neon: () => sql }));

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";
const scheduled = "2027-01-04T00:30:00Z";

function delivery(name: string, at = scheduled) {
  return new Request("https://function.invalid/run", {
    method: "POST",
    headers: { "x-neon-trigger-invocation-id": "run-1" },
    body: JSON.stringify({
      version: 1,
      invocation_id: "run-1",
      trigger: { id: "trigger-1", name, type: "schedule" },
      data: { scheduled_at: at },
    }),
  });
}

function labelRow(
  threadKey: string,
  modelId: string,
  verdict: string,
  positive: boolean,
  p: number,
  calledAt = "2026-12-30T00:00:00Z",
) {
  return {
    threadKey,
    platform: "reddit",
    modelId,
    probabilities: {
      alreadyAnswered: 0.1,
      liveOpening: p,
      founderCanAdd: p,
      concreteEvidence: p,
    },
    verdict,
    positive,
    skipReason: positive ? null : "insufficient-evidence",
    calledAt,
  };
}

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", workspace);
  vi.stubEnv("DATABASE_URL", "postgres://fake.invalid/test");
  sql.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("weekly learning drift report (#201)", () => {
  it("wires a weekly schedule in Neon config behind the learning-schedules flag", async () => {
    vi.stubEnv("VANTAGE_LEARNING_SCHEDULES", "on");
    vi.resetModules();
    const { default: config } = await import("../neon");
    expect(config.triggers).toMatchObject({
      "weekly-learning-drift": {
        type: "schedule",
        function: "learningdrift",
        functionPath: "/run",
        cron: "30 0 * * 1",
      },
    });
  });

  it("reports rates with explicit denominators, agreement, Brier and active thresholds", async () => {
    sql.mockResolvedValueOnce([
      { total: 10, labelled: 8, use: 3, edit: 1, skip: 4, notForMe: 2 },
    ]);
    sql.mockResolvedValueOnce([
      labelRow("secret-thread-1", "typesafeai-jev-1-14-0", "surface", true, 0.9),
      labelRow("secret-thread-1", "openjev-qwen35-4b", "surface", true, 0.85),
      labelRow("secret-thread-2", "typesafeai-jev-1-14-0", "surface", false, 0.2),
      labelRow("secret-thread-2", "openjev-qwen35-4b", "skip", false, 0.15),
    ]);
    sql.mockResolvedValueOnce([
      {
        modelId: "typesafeai-jev-1-14-0",
        platform: "reddit",
        question: "liveOpening",
        threshold: 0.9,
        sampleSize: 60,
        brier: 0.08,
      },
    ]);
    const response = await drift.fetch(delivery("weekly-learning-drift"));
    expect(response.status).toBe(200);
    const report = (await response.json()) as {
      ok: boolean;
      job: string;
      windowStart: string;
      windowEnd: string;
      labelledCount: number;
      decisions: Record<string, number>;
      denominators: Record<string, number>;
      rates: Record<string, number | null>;
      skipRate: number | null;
      useRate: number | null;
      editRate: number | null;
      agreement: { paired: number; agreed: number; rate: number | null };
      brierByModel: Record<string, { n: number; overall: number | null }>;
      activeThresholds: unknown[];
    };
    expect(report).toMatchObject({
      ok: true,
      job: "weekly-learning-drift",
      windowStart: "2026-12-28T00:00:00.000Z",
      windowEnd: "2027-01-04T00:00:00.000Z",
      labelledCount: 8,
      decisions: { total: 10, labelled: 8, use: 3, edit: 1, skip: 4, notForMe: 2 },
      denominators: { labelledDecisions: 8, agreementPairs: 2 },
      rates: { skip: 0.5, use: 0.375, edit: 0.125 },
      skipRate: 0.5,
      useRate: 0.375,
      editRate: 0.125,
      agreement: { paired: 2, agreed: 1, rate: 0.5 },
    });
    expect(report.brierByModel["typesafeai-jev-1-14-0"].n).toBe(2);
    expect(report.brierByModel["openjev-qwen35-4b"].n).toBe(2);
    expect(report.brierByModel["typesafeai-jev-1-14-0"].overall).toBeTypeOf("number");
    expect(report.activeThresholds).toEqual([
      {
        modelId: "typesafeai-jev-1-14-0",
        platform: "reddit",
        question: "liveOpening",
        threshold: 0.9,
        sampleSize: 60,
        brier: 0.08,
      },
    ]);
    expect(JSON.stringify(report)).not.toContain("secret-thread");
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(workspace);
    const queries = sql.mock.calls.map((call) => String(call[0]?.join?.("?") ?? ""));
    expect(queries[0]).toMatch(/from thread_decisions/i);
    expect(queries[1]).toMatch(/from decision_labels/i);
    expect(queries[2]).toMatch(/from gate_thresholds/i);
    for (const query of queries) expect(query).not.toMatch(/\b(insert|update|delete)\b/i);
  });

  it("reports null rates when there are no labelled decisions", async () => {
    sql.mockResolvedValueOnce([
      { total: 1, labelled: 0, use: 0, edit: 0, skip: 0, notForMe: 1 },
    ]);
    sql.mockResolvedValueOnce([]);
    sql.mockResolvedValueOnce([]);
    const report = await (await drift.fetch(delivery("weekly-learning-drift"))).json();
    expect(report).toMatchObject({
      labelledCount: 0,
      rates: { skip: null, use: null, edit: null },
      agreement: { paired: 0, agreed: 0, rate: null },
      brierByModel: {},
      activeThresholds: [],
    });
  });

  it("rejects wrong triggers and missing configuration without querying", async () => {
    expect((await drift.fetch(delivery("daily-client-zero"))).status).toBe(403);
    vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", "");
    expect((await drift.fetch(delivery("weekly-learning-drift"))).status).toBe(500);
    expect(sql).not.toHaveBeenCalled();
  });
});
