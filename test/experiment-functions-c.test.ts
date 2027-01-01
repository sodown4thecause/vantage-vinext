import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import reportJob from "../functions/experimentreport";
import ingest from "../functions/routineingest";
import { payloadSha256, ROUTINE_COUNTS } from "../lib/experiments/routine-results";

const sql = vi.hoisted(() => vi.fn());
vi.mock("@neondatabase/serverless", () => ({ neon: () => sql }));

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";
const at = "2026-12-30T12:25:00Z";

function delivery(name: string) {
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

const payload = {
  schema: "vantage-routine-result/1",
  routine: "problem-radar",
  runAt: "2026-12-29T23:30:00Z",
  status: "done",
  n: 40,
  baseline: 0.2,
  variant: 0.5,
  criticalRegressions: 0,
  counts: { ...Object.fromEntries(ROUTINE_COUNTS["problem-radar"].map((name) => [name, 0])), shown: 12 },
  evidenceUrls: ["https://example.invalid/private-evidence"],
  note: "PRIVATE-NOTE",
};
const experiment = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "aside-problem-radar",
  status: "active",
  rule: { direction: "higher", minN: 30, minDelta: 0.1 },
};

type Call = { text: string; values: unknown[] };
const calls = (): Call[] =>
  sql.mock.calls.map(([strings, ...values]) => ({ text: strings.join("?"), values }));
const writes = () => calls().filter((call) => /\b(insert into|update \w)/i.test(call.text));
const inserted = () => calls().filter((call) => /insert into eval_results/i.test(call.text));

function inbox(payloads: unknown[], experiments = [experiment]) {
  sql.mockImplementation(async (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (/from routine_inbox/i.test(text) && /^\s*select/i.test(text)) {
      return payloads.map((value, index) => ({ id: `row-${index}`, payload: value }));
    }
    if (/from experiments/i.test(text)) return experiments;
    if (/insert into eval_results/i.test(text)) return [{ claimed: 1, inserted: 1 }];
    return [];
  });
}

const run = async () => (await ingest.fetch(delivery("routine-ingest"))).json();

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

describe("routine-ingest", () => {
  it("claims and records a row in one statement with a computed verdict and counts only", async () => {
    inbox([payload]);
    const report = await run();
    expect(report).toMatchObject({ ok: true, pending: 1, ingested: 1, duplicates: 0, rejected: {} });
    const [statement] = inserted();
    expect(statement.text).toMatch(/update routine_inbox[\s\S]*for update skip locked/i);
    expect(statement.text).toMatch(/on conflict \(experiment_id, run_key\) do nothing/i);
    expect(statement.values).toEqual(
      expect.arrayContaining([
        `routine:${payloadSha256(payload)}`,
        experiment.id,
        "2026-12-29",
        "win",
        JSON.stringify(payload.counts),
      ]),
    );
    const everything = JSON.stringify([calls(), report, vi.mocked(console.info).mock.calls]);
    expect(everything).not.toMatch(/PRIVATE-NOTE|private-evidence/);
    expect(JSON.stringify(report)).not.toContain(workspace);
  });

  it("scopes every statement to the workspace and only writes its own tables", async () => {
    inbox([payload, { ...payload, verdict: "win" }]);
    await run();
    for (const call of calls()) expect(call.values).toContain(workspace);
    for (const call of writes()) {
      const tables = [...call.text.matchAll(/(?:insert into|update)\s+([a-z_]+)/gi)].map((m) => m[1]);
      for (const table of tables) {
        if (table.toLowerCase() === "skip") continue;
        expect(["routine_inbox", "eval_results"]).toContain(table);
      }
    }
  });

  it.each(["paused", "concluded"])("records nothing for a %s experiment", async (status) => {
    inbox([payload], [{ ...experiment, status }]);
    expect(await run()).toMatchObject({ ingested: 0, rejected: { inactive_experiment: 1 } });
    expect(inserted()).toEqual([]);
  });

  it.each(["no_data", "failed"])("keeps a %s run without a verdict", async (status) => {
    inbox([{ ...payload, status }]);
    await run();
    const [{ values }] = inserted();
    expect(values).toContain(status);
    expect(values).not.toContain("win");
    expect(values).not.toContain(0.5);
  });

  const blindCounts = Object.fromEntries(ROUTINE_COUNTS["blind-reply"].map((key) => [key, 5]));

  it("rejects with a reason code and writes no result", async () => {
    inbox([
      { ...payload, verdict: "win" },
      { ...payload, routine: "blind-reply", counts: blindCounts, candidate: "2026-12-28" },
      { ...payload, runAt: "2026-12-30T14:00:00Z" },
      { ...payload, runAt: "2026-12-15T00:00:00Z" },
    ]);
    const report = await run();
    expect((report as { rejected: unknown }).rejected).toEqual({
      invalid_payload: 1,
      unknown_experiment: 1,
      future_run: 1,
      stale_run: 1,
    });
    expect(inserted()).toEqual([]);
    const rejects = calls().filter((call) => /status = 'rejected'/i.test(call.text));
    expect(rejects.map((call) => call.values[0])).toEqual([
      "invalid_payload",
      "unknown_experiment",
      "future_run",
      "stale_run",
    ]);
  });

  it("keeps the candidate a routine tested and clears notes and links once a row is handled", async () => {
    inbox(
      [{ ...payload, routine: "blind-reply", counts: blindCounts, candidate: "2026-12-28" }, { ...payload, extra: 1 }],
      [{ ...experiment, slug: "aside-blind-reply" }],
    );
    await run();
    expect(inserted()[0]!.values).toContain(JSON.stringify({ ...blindCounts, candidate: "2026-12-28" }));
    const updates = calls().filter((call) => /update routine_inbox/i.test(call.text));
    expect(updates).toHaveLength(2);
    for (const { text } of updates) expect(text).toMatch(/payload = '\{\}'::jsonb/);
  });

  it("counts a redelivered payload as a duplicate, not a second result", async () => {
    inbox([payload]);
    const normal = sql.getMockImplementation()!;
    sql.mockImplementation(async (strings: TemplateStringsArray) =>
      /insert into eval_results/i.test(strings.join("?"))
        ? [{ claimed: 1, inserted: 0 }]
        : normal(strings),
    );
    expect(await run()).toMatchObject({ ingested: 0, duplicates: 1 });
  });

  it("does not leak driver errors and fails without configuration", async () => {
    sql.mockRejectedValue(new Error("password=hunter2"));
    const failed = await ingest.fetch(delivery("routine-ingest"));
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain("hunter2");
    sql.mockReset();
    vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", "nope");
    expect((await ingest.fetch(delivery("routine-ingest"))).status).toBe(500);
    expect(sql).not.toHaveBeenCalled();
  });
});

describe("experiment-report", () => {
  it("builds yesterday's report and upserts it for the workspace", async () => {
    sql.mockResolvedValueOnce([{ id: experiment.id, slug: experiment.slug, source: "aside", minN: 30 }]);
    sql.mockResolvedValueOnce([
      {
        experimentId: experiment.id,
        runDay: "2026-12-29",
        status: "done",
        verdict: "win",
        criticalRegressions: 0,
        n: 40,
        items: null,
        candidate: null,
      },
    ]);
    sql.mockResolvedValueOnce([
      { provider: "anyapi", used: "0.250000", limit: "0.6", stopped: false },
    ]);
    sql.mockResolvedValueOnce([]);
    const response = await reportJob.fetch(delivery("experiment-report"));
    expect(response.status).toBe(200);
    const report = await response.json();
    expect(report).toMatchObject({
      ok: true,
      day: "2026-12-29",
      ran: 1,
      wins: ["aside-problem-radar"],
      spend: { anyapi: { used: 0.25, limit: 0.6, stopped: false } },
    });
    const all = calls();
    for (const call of all) expect(call.values).toContain(workspace);
    expect(all[0].text).toMatch(/decision_rule->>'minN'/);
    expect(all[1].values).toEqual([workspace, "2026-12-29", "2026-12-29"]);
    expect(all[1].text).toMatch(/- 27 and/);
    expect(all[1].text).toMatch(/details->'items'[\s\S]*details->>'candidate'/);
    expect(writes()).toHaveLength(1);
    expect(writes()[0].text).toMatch(
      /insert into experiment_reports[\s\S]*on conflict \(workspace_id, day\) do update/i,
    );
    expect(JSON.stringify(report)).not.toContain(workspace);
  });

  it("rejects another trigger", async () => {
    expect((await reportJob.fetch(delivery("routine-ingest"))).status).toBe(403);
    expect(sql).not.toHaveBeenCalled();
  });
});
