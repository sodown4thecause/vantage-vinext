import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import replay from "../functions/evalreplay";
import stats from "../functions/clientzerostats";
import guidance from "../functions/expertguidance";
import usage from "../functions/tregusage";
import * as replayRunner from "../functions/replay";
import config from "../neon";

const sql = vi.hoisted(() => vi.fn());
vi.mock("@neondatabase/serverless", () => ({ neon: () => sql }));

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";
const scheduled = "2027-01-01T00:20:00Z";

function delivery(name: string, header = "run-1", at = scheduled, type = "schedule") {
  return new Request("https://function.invalid/run", {
    method: "POST",
    headers: header ? { "x-neon-trigger-invocation-id": header } : {},
    body: JSON.stringify({
      version: 1,
      invocation_id: "run-1",
      trigger: { id: "trigger-1", name, type },
      data: type === "schedule" ? { scheduled_at: at } : { bucket_name: "test", object_key: "data" },
      workspaceId: "ignored",
    }),
  });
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

describe("Neon scheduled functions", () => {
  it("wires independent schedules to the correct POST paths", () => {
    expect(config.triggers).toMatchObject({
      "nightly-eval": { type: "schedule", function: "evalreplay", functionPath: "/run", cron: "10 0 * * *" },
      "daily-client-zero": { type: "schedule", function: "clientzerostats", functionPath: "/run", cron: "20 0 * * *" },
    });
  });

  it("rejects direct, mismatched, malformed and wrong trigger deliveries before querying", async () => {
    const name = "daily-client-zero";
    for (const request of [
      new Request("https://function.invalid/run"),
      delivery(name, ""),
      delivery(name, "wrong"),
      delivery("nightly-eval"),
      delivery(name, "run-1", "invalid"),
      delivery(name, "run-1", scheduled, "storage_object_created"),
      new Request("https://function.invalid/run", { method: "POST", body: "{" }),
    ]) {
      expect((await stats.fetch(request)).status).toBeGreaterThanOrEqual(400);
    }
    expect((await replay.fetch(delivery(name))).ok).toBe(false);
    expect(sql).not.toHaveBeenCalled();
  });

  it("replays real offline adapters deterministically without database or network access", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const run = () => replay.fetch(delivery("nightly-eval"));
    const response = await run();
    expect(response.status).toBe(200);
    const report = await response.json();
    expect(report).toMatchObject({
      mode: "synthetic", total: 6, failed: 0, day: "2026-12-31",
      suites: { clefFlash: 2, clairic: 2, clef2: 2 },
    });
    expect(await (await run()).json()).toEqual(report);
    expect(network).not.toHaveBeenCalled();
    expect(sql).not.toHaveBeenCalled();
  });

  it("returns HTTP 500 for a missing suite or a failed assertion", async () => {
    const { runReplay } = replayRunner;
    const runner = vi.spyOn(replayRunner, "runReplay");
    runner.mockImplementationOnce(() => runReplay({ clefFlash: [], clairic: [], clef2: [] }));
    const empty = await replay.fetch(delivery("nightly-eval"));
    expect(empty.status).toBe(500);
    expect(await empty.json()).toMatchObject({ ok: false, error: "job_failed" });

    runner.mockImplementationOnce(() => runReplay({
      clefFlash: [async () => false], clairic: [async () => true], clef2: [async () => true],
    }));
    const regression = await replay.fetch(delivery("nightly-eval"));
    expect(regression.status).toBe(500);
    expect(await regression.json()).toMatchObject({
      ok: false, total: 3, failed: 1, failures: ["clefFlash-1"],
    });
  });

  it("pins the workspace on the server and rolls up the preceding UTC day without writes", async () => {
    sql.mockResolvedValue([{ runs: 4, done: 1, partial: 1, failed: 1, pending: 1, capped: 1,
      read: "10", relevant: "5", picked: "2", recordedCostUsd: "0.000150",
      threadsSaved: 3, picksSaved: 5, decisionsRecorded: 2,
      decisionsUse: 1, decisionsEdit: 0, decisionsNotForMe: 1, decisionsSkip: 0 }]);
    const run = () => stats.fetch(delivery("daily-client-zero"));
    const result = await (await run()).json();
    expect(result).toMatchObject({ day: "2026-12-31", runs: 4, done: 1, partial: 1, failed: 1,
      pending: 1, capped: 1, read: "10", relevant: "5", picked: "2", recordedCostUsd: "0.000150",
      threadsSaved: 3, picksSaved: 5, decisionsRecorded: 2,
      decisionsUse: 1, decisionsEdit: 0, decisionsNotForMe: 1, decisionsSkip: 0 });
    expect(await (await run()).json()).toEqual(result);
    const [parts, ...params] = sql.mock.calls[0];
    const query = parts.join("?");
    expect(query).toMatch(/from scan_runs\s+where workspace_id = \?\s+and created_at >= \?::timestamptz\s+and created_at < \?/i);
    expect(query).toMatch(/from threads\s+where workspace_id = \?\s+and created_at >= \?::timestamptz\s+and created_at < \?::timestamptz/i);
    expect(query).toMatch(/from scan_picks\s+where workspace_id = \?\s+and created_at >= \?::timestamptz\s+and created_at < \?::timestamptz/i);
    expect(query).toMatch(/from thread_decisions\s+where workspace_id = \?\s+and updated_at >= \?::timestamptz\s+and updated_at < \?::timestamptz\s+and action = 'use'/i);
    expect(query).toMatch(/from thread_decisions\s+where workspace_id = \?\s+and updated_at >= \?::timestamptz\s+and updated_at < \?::timestamptz\s+and action = 'edit'/i);
    expect(query).toMatch(/from thread_decisions\s+where workspace_id = \?\s+and updated_at >= \?::timestamptz\s+and updated_at < \?::timestamptz\s+and action = 'not_for_me'/i);
    expect(query).toMatch(/from thread_decisions\s+where workspace_id = \?\s+and updated_at >= \?::timestamptz\s+and updated_at < \?::timestamptz\s+and action = 'skip'/i);
    expect(query).not.toMatch(/\b(insert|update|delete)\b/i);
    const window = [workspace, "2026-12-31T00:00:00.000Z", "2027-01-01T00:00:00.000Z"];
    expect(params).toEqual([...window, ...window, ...window, ...window, ...window, ...window, ...window, ...window]);
    expect(JSON.stringify([result, vi.mocked(console.info).mock.calls])).not.toContain(workspace);
  });

  it("distinguishes an empty day from zero spend", async () => {
    sql.mockResolvedValue([{ runs: 0, done: 0, partial: 0, failed: 0, pending: 0, capped: 0,
      read: null, relevant: null, picked: null, recordedCostUsd: null,
      threadsSaved: 0, picksSaved: 0, decisionsRecorded: 0,
      decisionsUse: 0, decisionsEdit: 0, decisionsNotForMe: 0, decisionsSkip: 0 }]);
    const result = await stats.fetch(delivery("daily-client-zero"));
    expect(await result.json()).toMatchObject({ coverage: "no_runs", runs: 0, recordedCostUsd: null,
      threadsSaved: 0, picksSaved: 0, decisionsRecorded: 0,
      decisionsUse: 0, decisionsEdit: 0, decisionsNotForMe: 0, decisionsSkip: 0 });
  });

  it("reports saved threads, picks and per-action decisions in the same UTC window", async () => {
    sql.mockResolvedValue([{ runs: 1, done: 1, partial: 0, failed: 0, pending: 0, capped: 0,
      read: "2", relevant: "1", picked: "1", recordedCostUsd: "0.000001",
      threadsSaved: 7, picksSaved: 9, decisionsRecorded: 6,
      decisionsUse: 2, decisionsEdit: 1, decisionsNotForMe: 2, decisionsSkip: 1 }]);
    const response = await stats.fetch(delivery("daily-client-zero"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ coverage: "complete",
      threadsSaved: 7, picksSaved: 9, decisionsRecorded: 6,
      decisionsUse: 2, decisionsEdit: 1, decisionsNotForMe: 2, decisionsSkip: 1 });
    expect(sql).toHaveBeenCalledTimes(1);
  });

  it("fails closed on missing configuration or query failure without leaking errors", async () => {
    const run = () => stats.fetch(delivery("daily-client-zero"));
    vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", "");
    expect((await run()).status).toBe(500);
    expect(sql).not.toHaveBeenCalled();
    vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", workspace);
    sql.mockRejectedValue(new Error("private database details"));
    const response = await run();
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("private");
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain("private");
  });
});

describe("experiment loop wiring", () => {
  const functions = {
    experimentrunner: ["experiment-runner", "40 1-19/2 * * *"],
    budgetguard: ["budget-guard", "5 * * * *"],
    routineingest: ["routine-ingest", "25 * * * *"],
    icpsignaldigest: ["icp-signal-digest", "35 0 * * *"],
    gscopportunities: ["gsc-opportunities", "45 0 * * 1"],
    competitorwatch: ["competitor-watch", "15 1 * * 1"],
    experimentreport: ["experiment-report", "50 0 * * *"],
  } as const;
  const load = async (flag: string) => {
    vi.stubEnv("VANTAGE_EXPERIMENT_SCHEDULES", flag);
    vi.stubEnv("VANTAGE_LEARNING_SCHEDULES", "");
    vi.stubEnv("VANTAGE_GUIDANCE_SCHEDULE", "");
    vi.resetModules();
    return (await import("../neon")).default as unknown as {
      functions: Record<string, { source: string; env?: Record<string, { required: boolean }> }>;
      triggers: Record<string, unknown>;
    };
  };

  it("always registers the seven functions with valid slugs", async () => {
    const wired = (await load("")).functions;
    for (const slug of Object.keys(functions)) {
      expect(slug).toMatch(/^[a-z0-9]{1,20}$/);
      expect(wired[slug].source).toBe(`functions/${slug}.ts`);
      if (slug !== "gscopportunities") expect(wired[slug].env?.CLIENT_ZERO_WORKSPACE_ID.required).toBe(true);
    }
    expect(wired.experimentrunner.env?.TREG_TOKEN.required).toBe(false);
    expect(wired.competitorwatch.env?.TREG_TOKEN.required).toBe(false);
    expect(wired.budgetguard.env?.VANTAGE_BUDGET_NEON_GATEWAY.required).toBe(false);
    expect(wired.experimentrunner.env?.VANTAGE_BUDGET_NEON_GATEWAY.required).toBe(false);
  });

  it("adds no trigger while the flag is off", async () => {
    expect(Object.keys((await load("")).triggers).sort()).toEqual(["daily-client-zero", "nightly-eval"]);
  });

  it("adds all seven triggers with their UTC crons when the flag is on", async () => {
    const { triggers } = await load("on");
    expect(Object.keys(triggers)).toHaveLength(9);
    for (const [slug, [name, cron]] of Object.entries(functions)) {
      expect(triggers[name]).toEqual({ type: "schedule", function: slug, functionPath: "/run", cron });
    }
  });
});

describe("usage check wiring", () => {
  const load = async (flag: string) => {
    for (const name of ["EXPERIMENT_SCHEDULES", "LEARNING_SCHEDULES", "GUIDANCE_SCHEDULE"]) vi.stubEnv(`VANTAGE_${name}`, "");
    vi.stubEnv("VANTAGE_USAGE_SCHEDULE", flag);
    vi.resetModules();
    return (await import("../neon")).default as unknown as {
      functions: Record<string, { source: string; env?: Record<string, { required: boolean }> }>;
      triggers: Record<string, unknown>;
    };
  };

  it("registers the function, with a daily trigger only behind its flag", async () => {
    const off = await load("");
    expect(off.functions.tregusage?.source).toBe("functions/tregusage.ts");
    expect(off.functions.tregusage?.env?.TREG_ORG_ID.required).toBe(false);
    expect(off.triggers).not.toHaveProperty("treg-usage");
    expect((await load("on")).triggers["treg-usage"]).toEqual({
      type: "schedule", function: "tregusage", functionPath: "/run", cron: "10 3 * * *",
    });
  });

  it("calls nobody while treg and usage billing are not set up", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    for (const name of ["TREG_TOKEN", "TREG_ORG_ID", "POLAR_USAGE_BILLING_ENABLED"]) vi.stubEnv(name, "");
    const response = await usage.fetch(delivery("treg-usage"));
    expect(await response.json()).toMatchObject({ ok: true, treg: { status: "no_data" }, billing: { status: "off", sent: 0 } });
    expect(network).not.toHaveBeenCalled();
    expect(sql).not.toHaveBeenCalled();
  });

  it("still bills when treg is down, and reports the failure", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => String(url).startsWith("https://treg.to/")
      ? new Response("", { status: 503 }) : new Response("{}"));
    vi.stubEnv("TREG_TOKEN", "t");
    vi.stubEnv("TREG_ORG_ID", "7");
    vi.stubEnv("POLAR_USAGE_BILLING_ENABLED", "true");
    vi.stubEnv("POLAR_ACCESS_TOKEN", "p");
    vi.stubEnv("POLAR_USAGE_BILLING_START", "2027-02-01");
    let sent = false;
    sql.mockImplementation(async (parts: string[]) => {
      const query = parts.join("?");
      if (query.includes("set billed_at = now() where id = any")) { sent = true; return []; }
      return query.includes("u.cost_micro") && !sent
        ? [{ id: "c1", workspaceId: "11111111-1111-4111-8111-111111111111", feature: "x_search", provider: "anyapi", costMicro: "650", createdAt: "2027-02-01T00:00:00Z" }] : [];
    });
    const response = await usage.fetch(delivery("treg-usage"));
    expect(await response.json()).toMatchObject({ treg: { ok: false, status: "failed" }, billing: { status: "sent", sent: 1 } });
  });
});

describe("expert guidance wiring", () => {
  const load = async (flag: string) => {
    vi.stubEnv("VANTAGE_EXPERIMENT_SCHEDULES", "");
    vi.stubEnv("VANTAGE_LEARNING_SCHEDULES", "");
    vi.stubEnv("VANTAGE_GUIDANCE_SCHEDULE", flag);
    vi.resetModules();
    return (await import("../neon")).default as unknown as {
      functions: Record<string, { source: string; env?: Record<string, { required: boolean }> }>;
      triggers: Record<string, unknown>;
    };
  };

  it("registers the function, with a daily trigger only behind its flag", async () => {
    const off = await load("");
    expect(off.functions.expertguidance?.source).toBe("functions/expertguidance.ts");
    expect(off.functions.expertguidance?.env?.CLIENT_ZERO_WORKSPACE_ID.required).toBe(true);
    expect(off.functions.expertguidance?.env?.FIRECRAWL_API_KEY.required).toBe(false);
    expect(off.functions.expertguidance?.env?.VANTAGE_BUDGET_FIRECRAWL.required).toBe(false);
    expect(off.triggers).not.toHaveProperty("expert-guidance");
    const { triggers } = await load("on");
    expect(Object.keys(triggers)).toHaveLength(3);
    expect(triggers["expert-guidance"]).toEqual({
      type: "schedule", function: "expertguidance", functionPath: "/run", cron: "20 2 * * *",
    });
  });

  it("does nothing without a Firecrawl key, and calls no provider when the budget is denied", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const run = () => guidance.fetch(delivery("expert-guidance"));
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    expect(await (await run()).json()).toMatchObject({ ok: true, status: "no_data", topics: 0, credits: 0 });
    expect(sql).not.toHaveBeenCalled();
    vi.stubEnv("FIRECRAWL_API_KEY", "fc-test");
    sql.mockResolvedValue([]);
    const response = await run();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "skipped_budget", topics: 0, credits: 0 });
    expect(network).not.toHaveBeenCalled();
  });
});
