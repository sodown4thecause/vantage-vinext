import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DecideFn, DecisionAnswer } from "@/lib/ai/decision";
import {
  calibrateDecisionLabels,
  calibrateThreshold,
  passProbability,
  type GateCalibrationRow,
} from "@/lib/gate/thresholds";
import { createDecisionJudge } from "@/lib/gate/decision-judge";
import calibrate from "../functions/calibrate";

const sql = vi.hoisted(() => vi.fn());
vi.mock("@neondatabase/serverless", () => ({ neon: () => sql }));

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";

function delivery(name: string) {
  return new Request("https://function.invalid/run", {
    method: "POST",
    headers: { "x-neon-trigger-invocation-id": "run-1" },
    body: JSON.stringify({
      version: 1,
      invocation_id: "run-1",
      trigger: { id: "trigger-1", name, type: "schedule" },
      data: { scheduled_at: "2027-01-01T00:15:00Z" },
    }),
  });
}

const answers = (overrides: Record<string, DecisionAnswer> = {}) => ({
  alreadyAnswered: { type: "boolean", probability: 0.1 } as DecisionAnswer,
  liveOpening: { type: "boolean", probability: 0.8 } as DecisionAnswer,
  founderCanAdd: { type: "boolean", probability: 0.8 } as DecisionAnswer,
  concreteEvidence: { type: "boolean", probability: 0.8 } as DecisionAnswer,
  ...overrides,
});

const judgeInput = () => ({
  platform: "reddit" as const,
  community: "r/SaaS",
  threadId: "t3_thread",
  title: "Title",
  body: "Body",
  author: "op",
  flair: null,
  opReplies: [],
  ageHours: 2,
});

function sample(passProbability: number, positive: boolean) {
  return { passProbability, positive };
}

beforeEach(() => {
  sql.mockReset();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", workspace);
  vi.stubEnv("DATABASE_URL", "postgres://fake.invalid/test");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("gate calibration (#196)", () => {
  it("inverts alreadyAnswered into a pass probability", () => {
    expect(passProbability("alreadyAnswered", 0.2)).toBeCloseTo(0.8);
    expect(passProbability("liveOpening", 0.2)).toBeCloseTo(0.2);
  });

  it("keeps 0.5 below the minimum sample size", () => {
    const samples = Array.from({ length: 49 }, () => sample(0.9, true));
    const result = calibrateThreshold(samples, { minN: 50 });
    expect(result).toMatchObject({ threshold: 0.5, sampleSize: 49, stored: false });
  });

  it("picks the most permissive cutoff meeting the precision target", () => {
    const positives = Array.from({ length: 60 }, () => sample(0.9, true));
    const negatives = Array.from({ length: 40 }, () => sample(0.4, false));
    const samples = [...positives, ...negatives];
    expect(calibrateThreshold(samples, { minN: 50, targetPrecision: 0.9 }))
      .toMatchObject({ threshold: 0.9, sampleSize: 100, stored: true });
    expect(calibrateThreshold(samples, { minN: 50, targetPrecision: 0.5 }))
      .toMatchObject({ threshold: 0.4, stored: true });
  });

  it("reports thresholds per model × platform × question, Brier and model agreement", () => {
    const rows: GateCalibrationRow[] = [];
    const make = (
      threadKey: string,
      modelId: string,
      platform: string,
      verdict: "surface" | "skip",
      positive: boolean,
      probability: number,
      calledAt: string,
    ): GateCalibrationRow => ({
      threadKey,
      platform,
      modelId,
      probabilities: {
        alreadyAnswered: 0.1,
        liveOpening: probability,
        founderCanAdd: probability,
        concreteEvidence: probability,
      },
      verdict,
      positive,
      skipReason: positive ? null : "insufficient-evidence",
      calledAt,
    });
    for (let i = 0; i < 30; i += 1) {
      rows.push(make(`good-${i}`, "typesafeai-jev-1-14-0", "reddit", "surface", true, 0.9, "2027-01-01T00:00:00Z"));
      rows.push(make(`good-${i}`, "openjev-qwen35-4b", "reddit", "surface", true, 0.85, "2027-01-01T00:00:00Z"));
      rows.push(make(`bad-${i}`, "typesafeai-jev-1-14-0", "reddit", "surface", false, 0.2, "2027-01-01T00:00:00Z"));
      rows.push(make(`bad-${i}`, "openjev-qwen35-4b", "reddit", "skip", false, 0.15, "2027-01-01T00:00:00Z"));
    }
    // An older call must not override the latest call for the same model+thread.
    rows.push(make("good-0", "typesafeai-jev-1-14-0", "reddit", "skip", false, 0.05, "2026-12-31T00:00:00Z"));
    const report = calibrateDecisionLabels(rows, { minN: 10, targetPrecision: 0.9 });
    expect(report.labelled).toEqual({ total: 120, positive: 60, negative: 60 });
    const jevLive = report.thresholds.find(
      (t) => t.modelId === "typesafeai-jev-1-14-0" && t.platform === "reddit" && t.question === "liveOpening",
    );
    expect(jevLive).toMatchObject({ threshold: 0.9, sampleSize: 60, stored: true });
    expect(report.brierByModel["typesafeai-jev-1-14-0"]?.overall).toBeTypeOf("number");
    expect(report.agreement).toMatchObject({ paired: 60, agreed: 30 });
    expect(report.agreement.rate).toBeCloseTo(0.5);
    expect(JSON.stringify(report)).not.toContain("good-");
  });

  it("uses stored per-question thresholds and falls back to 0.5", async () => {
    const decide = vi.fn<DecideFn>(async () => ({
      answers: answers({ liveOpening: { type: "boolean", probability: 0.8 } }),
    }));
    const stored = createDecisionJudge({
      decide,
      workspaceId: workspace,
      loadThresholds: async () => ({ liveOpening: 0.9 }),
    });
    const storedVerdict = await stored(judgeInput());
    expect(storedVerdict.decision).toBe("skip");
    expect(storedVerdict.reason).toBe("no-concrete-opening");

    const fallback = createDecisionJudge({
      decide,
      workspaceId: workspace,
      loadThresholds: async () => ({}),
    });
    expect((await fallback(judgeInput())).decision).toBe("surface");
  });

  it("runs the shadow model beside the primary without changing the verdict", async () => {
    const seen: string[] = [];
    const decide = vi.fn<DecideFn>(async (input) => {
      seen.push(input.modelId ?? "");
      if (input.modelId === "openjev-qwen35-4b") throw new Error("shadow failed");
      return { answers: answers() };
    });
    const judge = createDecisionJudge({
      threshold: 0.5,
      modelId: "typesafeai-jev-1-14-0",
      shadowModelId: "openjev-qwen35-4b",
      decide,
    });
    expect((await judge(judgeInput())).decision).toBe("surface");
    expect(seen).toEqual(["typesafeai-jev-1-14-0", "openjev-qwen35-4b"]);
  });

  it("wires nightly-calibrate behind the learning-schedules flag and returns a counts-only report", async () => {
    vi.stubEnv("VANTAGE_LEARNING_SCHEDULES", "on");
    vi.resetModules();
    const { default: config } = await import("../neon");
    expect(config.triggers).toMatchObject({
      "nightly-eval": { function: "evalreplay", cron: "10 0 * * *" },
      "nightly-calibrate": { function: "calibrate", functionPath: "/run", cron: "15 0 * * *" },
    });
    vi.stubEnv("VANTAGE_LEARNING_SCHEDULES", "");
    vi.resetModules();
    const { default: disabled } = await import("../neon");
    expect(disabled.triggers).not.toHaveProperty("nightly-calibrate");
    vi.stubEnv("VANTAGE_GATE_MIN_N", "1");
    const row = {
      threadKey: "t1",
      platform: "reddit",
      modelId: "typesafeai-jev-1-14-0",
      probabilities: { alreadyAnswered: 0.1, liveOpening: 0.9, founderCanAdd: 0.9, concreteEvidence: 0.9 },
      verdict: "surface",
      positive: true,
      skipReason: null,
      calledAt: "2027-01-01T00:00:00Z",
    };
    sql.mockResolvedValueOnce([row]);
    sql.mockResolvedValue([]);
    const response = await calibrate.fetch(delivery("nightly-calibrate"));
    expect(response.status).toBe(200);
    const report = (await response.json()) as {
      ok: boolean;
      n: number;
      labelled: { total: number; positive: number; negative: number };
      agreement: { paired: number; agreed: number; rate: number | null };
      thresholds: unknown[];
    };
    expect(report).toMatchObject({
      ok: true, n: 1, labelled: { total: 1, positive: 1, negative: 0 },
      agreement: { paired: 0, agreed: 0, rate: null },
    });
    expect(report.thresholds.length).toBe(4);
    expect(Object.keys(report).sort()).toEqual(
      [
        "agreement", "brierByModel", "day", "invocationId",
        "job", "labelled", "minN", "n", "ok", "targetPrecision", "thresholds",
      ].sort(),
    );
    for (const threshold of report.thresholds as Array<Record<string, unknown>>) {
      expect(Object.keys(threshold).sort()).toEqual(
        ["brier", "modelId", "platform", "question", "sampleSize", "threshold"],
      );
    }
    expect(JSON.stringify(report)).not.toContain("liveOpening\":0.9,\"verdict");
    // One select + four INSERT INTO gate_thresholds writes with values.
    expect(sql.mock.calls).toHaveLength(5);
    const writes = sql.mock.calls.slice(1);
    for (const call of writes) {
      expect(String(call[0]?.join?.("?") ?? "")).toMatch(/insert into gate_thresholds/i);
    }
    const writeParams = writes.flatMap((call) => call.slice(1));
    expect(writeParams).toContain("alreadyAnswered");
    expect(writeParams).toContain("liveOpening");
  });

  it("stores the alreadyAnswered cutoff on the raw probability scale", () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({
      threadKey: `t-${i}`,
      platform: "reddit",
      modelId: "typesafeai-jev-1-14-0",
      probabilities: {
        alreadyAnswered: i < 40 ? 0.1 : 0.2,
        liveOpening: 0.9,
        founderCanAdd: 0.9,
        concreteEvidence: 0.9,
      },
      verdict: "surface",
      positive: i < 40,
      skipReason: i < 40 ? null : "already-answered",
      calledAt: "2027-01-01T00:00:00Z",
    }));
    const report = calibrateDecisionLabels(rows, { minN: 10, targetPrecision: 0.9 });
    const already = report.thresholds.find((t) => t.question === "alreadyAnswered");
    // Positive rows have raw 0.1; runtime skips when raw >= threshold.
    expect(already?.threshold).toBeGreaterThan(0.1);
    expect(already?.threshold).toBeLessThan(0.2);
  });

  it("ships the pinned gate_thresholds migration", () => {
    const migration = readFileSync("drizzle/pending/0015_gate_thresholds.sql", "utf8");
    expect(migration).toContain("PINNED UNAPPLIED");
    expect(migration).toContain('CREATE TABLE "gate_thresholds"');
    for (const column of ["workspace_id", "model_id", "platform", "question", "threshold", "sample_size", "brier", "active"]) {
      expect(migration).toContain(`"${column}"`);
    }
    expect(migration).toContain('CREATE UNIQUE INDEX "gate_thresholds_active_uidx"');
  });
});
