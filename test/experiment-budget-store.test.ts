import { describe, expect, it, vi } from "vitest";
import { createNeonBudgetStore } from "@/lib/experiments/budget-store";

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";
type Tagged = [TemplateStringsArray, ...unknown[]];
const text = (call: unknown) => (call as Tagged)[0].join("?").replace(/\s+/g, " ");

describe("Neon budget store", () => {
  it("reserves in one guarded statement scoped to the workspace", async () => {
    const sql = vi.fn(async () => [{ reserved: 1 }]);
    const store = createNeonBudgetStore(sql as never, workspace);
    expect(await store.reserve("anyapi", "2027-01-05", 0.05, 0.6)).toBe(true);
    expect(sql).toHaveBeenCalledTimes(1);
    const statement = text(sql.mock.calls[0]);
    expect(statement).toContain("on conflict (workspace_id, provider, day) do update");
    expect(statement).toContain("stopped_at is null");
    expect((sql.mock.calls[0] as unknown as Tagged).slice(1)).toEqual([workspace, "anyapi", "2027-01-05", 0.6, 0.05]);
  });

  it("denies when no row comes back, and denies a first charge above the limit without a query", async () => {
    const sql = vi.fn(async () => []);
    const store = createNeonBudgetStore(sql as never, workspace);
    expect(await store.reserve("anyapi", "2027-01-05", 0.05, 0.6)).toBe(false);
    sql.mockClear();
    expect(await store.reserve("anyapi", "2027-01-05", 0.7, 0.6)).toBe(false);
    expect(sql).not.toHaveBeenCalled();
  });

  it("never lets an adjustment take the held amount below zero", async () => {
    const sql = vi.fn(async () => []);
    await createNeonBudgetStore(sql as never, workspace).adjust("anyapi", "2027-01-05", -0.05);
    expect(text(sql.mock.calls[0])).toContain("greatest(0,");
    expect((sql.mock.calls[0] as unknown as Tagged).slice(1)).toEqual([-0.05, workspace, "anyapi", "2027-01-05"]);
  });
});
