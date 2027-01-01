import { describe, expect, it, vi } from "vitest";
import { createNeonExperimentStore } from "../lib/experiments/experiment-store";
import { runNext, type RunnerDeps } from "../lib/experiments/runner";
import type { BudgetStore, EvalOutcome, Experiment } from "../lib/experiments/types";

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";

const experiment: Experiment = {
  id: "exp-1",
  slug: "basket-a",
  source: "neon",
  kind: "query_basket",
  status: "active",
  hypothesis: "h",
  metric: "m",
  decisionRule: { direction: "higher", minN: 10, minDelta: 0.1 },
  config: { charges: [{ provider: "neon_gateway", units: 0.04 }, { provider: "treg_free", units: 4 }] },
};

const done: EvalOutcome = {
  status: "done", n: 20, baseline: 0.2, variant: 0.5, criticalRegressions: 0, details: { relevant: 10 },
};

function fakes(options: { picked?: Experiment | null; deny?: string; outcome?: () => Promise<EvalOutcome> } = {}) {
  const claimed = new Set<string>();
  const store = {
    next: vi.fn(async () => (options.picked === undefined ? experiment : options.picked)),
    claim: vi.fn(async ({ runKey }: { experimentId: string; runKey: string; runDay: string }) => {
      if (claimed.has(runKey)) return null;
      claimed.add(runKey);
      return "result-1";
    }),
    finish: vi.fn(async () => {}),
  };
  const budgetStore: BudgetStore = {
    reserve: vi.fn(async (provider) => provider !== options.deny),
    adjust: vi.fn(async () => {}),
  };
  const evaluate = vi.fn(async (_e: Experiment, ports: unknown) => {
    const meter = (ports as { meter: { spend(p: string, u: number): void } }).meter;
    meter.spend("treg_free", 2);
    meter.spend("neon_gateway", 0.01);
    return options.outcome ? options.outcome() : done;
  });
  const deps: RunnerDeps = {
    day: "2027-01-01",
    index: 3,
    store,
    budgetStore,
    ports: (_experiment, meter) => ({ meter }) as never,
    evaluate: evaluate as never,
    env: {},
  };
  return { deps, store, budgetStore, evaluate };
}

describe("runNext", () => {
  it("claims the slot, budgets, evaluates, decides and records the run", async () => {
    const { deps, store, evaluate } = fakes();
    expect(await runNext(deps)).toEqual({
      claimed: true, slug: "basket-a", status: "done", verdict: "win", n: 20, costUsd: 0.01,
    });
    expect(store.claim).toHaveBeenCalledWith({ experimentId: "exp-1", runKey: "2027-01-01:3", runDay: "2027-01-01" });
    expect(evaluate.mock.calls[0][0]).toBe(experiment);
    expect((evaluate.mock.calls[0] as unknown[])[2]).toEqual({ day: "2027-01-01", index: 3 });
    expect(store.finish).toHaveBeenCalledWith("result-1", {
      status: "done", n: 20, baseline: 0.2, variant: 0.5, delta: 0.3, verdict: "win",
      criticalRegressions: 0, costUsd: 0.01,
      details: { relevant: 10, units: { treg_free: 2, neon_gateway: 0.01 } },
    });
  });

  it("does no work for a slot that is already claimed", async () => {
    const { deps, evaluate, budgetStore } = fakes();
    await runNext(deps);
    expect(await runNext(deps)).toEqual({ claimed: false });
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(budgetStore.reserve).toHaveBeenCalledTimes(2);
  });

  it("does nothing without an experiment", async () => {
    const { deps, store } = fakes({ picked: null });
    expect(await runNext(deps)).toEqual({ claimed: false });
    expect(store.claim).not.toHaveBeenCalled();
  });

  it("records a denied budget as skipped without evaluating", async () => {
    const { deps, store, evaluate } = fakes({ deny: "treg_free" });
    expect(await runNext(deps)).toMatchObject({ claimed: true, status: "skipped_budget", verdict: null });
    expect(evaluate).not.toHaveBeenCalled();
    expect(store.finish).toHaveBeenCalledWith("result-1", expect.objectContaining({
      status: "skipped_budget", costUsd: 0, details: { provider: "treg_free" },
    }));
  });

  it("marks a thrown evaluation failed without keeping the message", async () => {
    const { deps, store } = fakes({ outcome: async () => { throw new Error("secret provider body"); } });
    const result = await runNext(deps);
    expect(result).toMatchObject({ claimed: true, status: "failed", verdict: null, costUsd: 0.01 });
    expect(store.finish).toHaveBeenCalledWith("result-1", expect.objectContaining({
      status: "failed", details: { units: { treg_free: 2, neon_gateway: 0.01 } },
    }));
    expect(JSON.stringify([result, store.finish.mock.calls])).not.toContain("secret");
  });

  it("never stores text an evaluator returns in details", async () => {
    for (const details of [{ title: "a thread title" }, { items: ["https://example.invalid/post"] }, { "@handle": 1 }]) {
      const { deps, store } = fakes({ outcome: async () => ({ ...done, details }) as never });
      expect(await runNext(deps)).toMatchObject({ status: "failed", verdict: null });
      expect(JSON.stringify(store.finish.mock.calls)).not.toMatch(/thread title|example\.invalid|@handle/);
    }
  });

  it("marks unreadable charges failed before spending", async () => {
    const { deps, evaluate, budgetStore } = fakes({ picked: { ...experiment, config: {} } });
    expect(await runNext(deps)).toMatchObject({ status: "failed" });
    expect(budgetStore.reserve).not.toHaveBeenCalled();
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("records no_data with its reason and no verdict", async () => {
    const { deps, store } = fakes({ outcome: async () => ({ status: "no_data", reason: "no_labels" }) });
    expect(await runNext(deps)).toMatchObject({ status: "no_data", verdict: null, n: 0 });
    expect(store.finish).toHaveBeenCalledWith("result-1", expect.objectContaining({
      status: "no_data", baseline: null, delta: null,
      details: { reason: "no_labels", units: { treg_free: 2, neon_gateway: 0.01 } },
    }));
  });
});

describe("Neon experiment store", () => {
  const recorder = (rows: unknown[] = []) => {
    const sql = vi.fn(async (_parts: TemplateStringsArray, ..._values: unknown[]) => rows);
    return { sql, store: createNeonExperimentStore(sql as never, workspace) };
  };
  const text = (call: unknown[]) => (call[0] as string[]).join("?").replace(/\s+/g, " ");

  it("picks an active neon experiment: never run first, then oldest run, priority, slug", async () => {
    const { sql, store } = recorder([{ ...experiment, segment: null }]);
    expect((await store.next())?.slug).toBe("basket-a");
    const query = text(sql.mock.calls[0]);
    expect(query).toMatch(/e\.workspace_id = \?::uuid/);
    expect(query).toMatch(/e\.status = 'active' and e\.source = 'neon'/);
    expect(query).toMatch(/order by .*max\(r\.started_at\).* asc nulls first, e\.priority, e\.slug limit 1/);
    // Only a fresh running row holds an experiment back; a stale one does not.
    expect(query).toMatch(/not exists .*status = 'running' and \w+\.started_at > now\(\) - interval '1 hour'/);
    expect(await recorder([]).store.next()).toBeNull();
  });

  it("claims a slot once across experiments and re-deliveries", async () => {
    const { sql, store } = recorder([{ id: "result-1" }]);
    expect(await store.claim({ experimentId: "exp-1", runKey: "2027-01-01:3", runDay: "2027-01-01" })).toBe("result-1");
    const query = text(sql.mock.calls[0]);
    expect(query).toMatch(/insert into eval_results/);
    expect(query).toMatch(/where not exists \(.*from eval_results where workspace_id = \?::uuid and run_key = \? \)/);
    expect(query).toMatch(/on conflict \(experiment_id, run_key\) do nothing returning id/);
    // The same slot again, on a database that keeps the first claim, for this or any other experiment.
    const taken = new Set<unknown>();
    const stateful = createNeonExperimentStore((async (_parts: TemplateStringsArray, ...values: unknown[]) => {
      const key = values.find((value) => value === "2027-01-01:4");
      if (taken.has(key)) return [];
      taken.add(key);
      return [{ id: "result-2" }];
    }) as never, workspace);
    expect(await stateful.claim({ experimentId: "exp-1", runKey: "2027-01-01:4", runDay: "2027-01-01" })).toBe("result-2");
    expect(await stateful.claim({ experimentId: "exp-2", runKey: "2027-01-01:4", runDay: "2027-01-01" })).toBeNull();
  });

  it("closes a crashed run as failed when the next slot is claimed", async () => {
    const { sql, store } = recorder([{ id: "result-1" }]);
    await store.claim({ experimentId: "exp-1", runKey: "2027-01-01:3", runDay: "2027-01-01" });
    expect(text(sql.mock.calls[0])).toMatch(
      /update eval_results set status = 'failed', finished_at = now\(\) where workspace_id = \?::uuid and status = 'running' and started_at < now\(\) - interval '1 hour'/);
  });

  it("finishes only its own workspace's row", async () => {
    const { sql, store } = recorder();
    await store.finish("result-1", {
      status: "done", n: 1, baseline: 0, variant: 1, delta: 1, verdict: "win",
      criticalRegressions: 0, details: { a: 1 }, costUsd: 0.5,
    });
    const query = text(sql.mock.calls[0]);
    expect(query).toMatch(/update eval_results set .* where workspace_id = \?::uuid and id = \?::uuid/);
    expect(sql.mock.calls[0]).toContain(workspace);
    expect(sql.mock.calls[0]).toContain('{"a":1}');
  });
});
