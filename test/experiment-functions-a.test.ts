import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import guard from "../functions/budgetguard";
import runner from "../functions/experimentrunner";

const sql = vi.hoisted(() => vi.fn());
const evaluate = vi.hoisted(() => vi.fn());
const createNeonPorts = vi.hoisted(() => vi.fn());
vi.mock("@neondatabase/serverless", () => ({ neon: () => sql }));
vi.mock("../lib/experiments/evaluators", () => ({ evaluate }));
vi.mock("../lib/experiments/ports", () => ({ createNeonPorts }));

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";

function delivery(name: string, at: string) {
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
const calls = () => sql.mock.calls.map(([parts, ...values]) => ({ query: (parts as string[]).join("?").replace(/\s+/g, " "), values }));
const logged = () => JSON.stringify(vi.mocked(console.info).mock.calls);

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", workspace);
  vi.stubEnv("DATABASE_URL", "postgres://fake.invalid/test");
  vi.stubEnv("TREG_TOKEN", "secret-token");
  sql.mockReset();
  evaluate.mockReset();
  createNeonPorts.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("experiment-runner function", () => {
  const row = {
    id: "exp-1", slug: "basket-a", source: "neon", kind: "query_basket", segment: null, hypothesis: "h", metric: "m",
    decisionRule: { direction: "higher", minN: 1, minDelta: 0.1 }, config: { charges: [{ provider: "treg_free", units: 2 }] },
    status: "active", priority: 100,
  };
  const at = "2027-01-02T07:40:00Z";

  it("takes day and slot from the scheduled time and wires workspace-scoped ports", async () => {
    sql.mockImplementation(async (parts: string[]) => {
      const query = parts.join("?");
      if (/from experiments/.test(query)) return [row];
      if (/insert into eval_results/.test(query)) return [{ id: "result-1" }];
      return [{ reserved: 1 }];
    });
    createNeonPorts.mockReturnValue({});
    evaluate.mockResolvedValue({ status: "done", n: 4, baseline: 0, variant: 1, criticalRegressions: 0, details: {} });
    const response = await runner.fetch(delivery("experiment-runner", at));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ day: "2027-01-02", slot: 3, claimed: true, slug: "basket-a", status: "done" });
    expect(evaluate.mock.calls[0][2]).toEqual({ day: "2027-01-02", index: 3 });
    expect(createNeonPorts.mock.calls[0][0]).toMatchObject({
      workspaceId: workspace, experimentId: "exp-1", day: "2027-01-02", tregToken: "secret-token",
    });
    for (const call of calls()) expect(call.values).toContain(workspace);
    // Live spend since the last hourly guard is counted before anything is reserved.
    const order = calls().map((call) => call.query);
    const reserve = order.findIndex((query) => /set reserved = budget\.reserved/.test(query));
    expect(order.findIndex((query) => /from usage_events/.test(query))).toBeGreaterThanOrEqual(0);
    expect(order.findLastIndex((query) => /external = excluded\.external/.test(query))).toBeLessThan(reserve);
    expect(logged()).not.toContain(workspace);
    expect(logged()).not.toContain("secret-token");
  });

  it("fails closed without configuration and rejects other triggers", async () => {
    expect((await runner.fetch(delivery("budget-guard", at))).status).toBe(403);
    vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", "nope");
    expect((await runner.fetch(delivery("experiment-runner", at))).status).toBe(500);
    expect(sql).not.toHaveBeenCalled();
  });
});

describe("budget-guard function", () => {
  const at = "2027-01-02T13:05:00Z";

  it("writes today's limit and external use for every provider and counts unknown names", async () => {
    vi.stubEnv("VANTAGE_BUDGET_ANYAPI", "0.1");
    vi.stubEnv("FIRECRAWL_CREDIT_USD", "0.002");
    sql.mockImplementation(async (parts: string[]) => {
      const query = parts.join("?");
      if (/from usage_events/.test(query)) {
        return [
          { provider: "neon-gateway", calls: 4, costUsd: 0.5 },
          { provider: "firecrawl", calls: 2, costUsd: 0.01 },
          { provider: "anyapi", calls: 3, costUsd: 0.2 },
          { provider: "dataforseo", calls: 2, costUsd: 0.3 },
          { provider: "ai_gateway", calls: 5, costUsd: 1 },
          { provider: null, calls: 1, costUsd: 1 },
        ];
      }
      return /insert into provider_budget_days/.test(query) ? [{ stopped: false }] : [];
    });
    const response = await guard.fetch(delivery("budget-guard", at));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, day: "2027-01-02", unknownProviderRows: 6, unknownProviderUsd: 2 });
    const [read, ...writes] = calls();
    expect(read.query).toMatch(/where workspace_id = \?::uuid and kind in \('scan_call', 'dataforseo\.usage'\)/);
    expect(read.values).toEqual([workspace, "2027-01-02", "2027-01-02"]);
    expect(writes).toHaveLength(7);
    const external = Object.fromEntries(writes.map((w) => [w.values[1], [w.values[3], w.values[4]]]));
    expect(external).toEqual({
      firecrawl: [500, 5], treg_free: [338, 0], dataforseo: [2, 0.3],
      anyapi: [0.1, 0.2], neon_gateway: [7, 0.5], cloudflare_gateway: [0.3, 0], treg_paid: [1, 0],
    });
    for (const write of writes) {
      expect(write.values[0]).toBe(workspace);
      expect(write.values[2]).toBe("2027-01-02");
      expect(write.query).toMatch(/stopped_at = case when budget\.reserved \+ excluded\.external >= excluded\.limit_units then coalesce\(budget\.stopped_at, now\(\)\) else budget\.stopped_at end/);
    }
    expect(logged()).not.toContain(workspace);
  });

  it("still counts Firecrawl use when the credit price is not a real number", async () => {
    vi.stubEnv("FIRECRAWL_CREDIT_USD", "Infinity");
    sql.mockImplementation(async (parts: string[]) =>
      /from usage_events/.test(parts.join("?")) ? [{ provider: "firecrawl", calls: 1, costUsd: 0.05 }] : [{ stopped: false }]);
    expect(await (await guard.fetch(delivery("budget-guard", at))).json()).toMatchObject({ external: { firecrawl: 5 } });
  });

  it("reports which providers are stopped", async () => {
    sql.mockImplementation(async (parts: string[], ...values: unknown[]) =>
      /insert into/.test(parts.join("?")) ? [{ stopped: values[1] === "anyapi" }] : []);
    expect(await (await guard.fetch(delivery("budget-guard", at))).json()).toMatchObject({ stopped: ["anyapi"] });
  });

  it("does not leak driver errors", async () => {
    sql.mockRejectedValue(new Error("private database details"));
    const response = await guard.fetch(delivery("budget-guard", at));
    expect(response.status).toBe(500);
    expect((await response.text()) + logged()).not.toContain("private");
  });
});

describe("write boundary", () => {
  it("writes only to the new experiment tables", () => {
    const allowed = new Set(["experiments", "eval_results", "provider_budget_days"]);
    const written = [
      "lib/experiments/experiment-store.ts", "lib/experiments/runner.ts", "lib/experiments/budget-store.ts",
      "lib/experiments/external-spend.ts",
      "functions/experimentrunner.ts", "functions/budgetguard.ts", "scripts/experiments/seed.ts",
      "lib/experiments/evaluators.ts", "lib/experiments/ports.ts",
    ].flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/\b(?:insert\s+into|delete\s+from|update(?!\s+set\b))\s+([a-z_]+)/gi)].map((m) => m[1]));
    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((table) => !allowed.has(table))).toEqual([]);
  });
});
