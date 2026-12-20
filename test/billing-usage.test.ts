import { beforeEach, describe, expect, it, vi } from "vitest";

import { createPlanCallGate } from "@/lib/billing/paid-call-gate";
import {
  PlanLimitError,
  consumeCharges,
  memoryUsageStore,
  readUsage,
  resetMemoryUsageStore,
  type ConsumeDeps,
} from "@/lib/billing/usage";
import {
  memoryBillingStore,
  resetMemoryBillingStore,
} from "@/lib/billing/store";
import type { PaidCallGate } from "@/lib/providers/paid-call";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000083";
const DAY1 = new Date("2026-12-17T12:00:00Z");
const DAY2 = new Date("2026-12-18T12:00:00Z");
const NEXT_MONTH = new Date("2027-01-01T12:00:00Z");

function deps(plan: "free" | "pro" = "free", now = DAY1): ConsumeDeps {
  return {
    usageStore: memoryUsageStore,
    billingStore: memoryBillingStore,
    resolveManualPlan: async () => plan,
    now,
  };
}

beforeEach(() => {
  resetMemoryUsageStore();
  resetMemoryBillingStore();
});

describe("atomic plan usage caps", () => {
  it("charges mixed scan, SEO and model buckets together within the cap", async () => {
    await consumeCharges(
      WORKSPACE_ID,
      [
        { key: "scored_leads_per_day", units: 2 },
        { key: "deep_searches_per_month", units: 1 },
        { key: "seo_credits_per_month", units: 2 },
        { key: "seo_questions_per_month", units: 3 },
      ],
      deps("pro"),
    );
    const usage = await readUsage(WORKSPACE_ID, deps("pro"));
    expect(usage).toEqual({
      scored_leads_per_day: 2,
      deep_searches_per_month: 1,
      seo_credits_per_month: 2,
      seo_questions_per_month: 3,
    });
  });

  it("consumes nothing when any bucket in a mixed charge would exceed its cap", async () => {
    let thrown: unknown;
    try {
      await consumeCharges(
        WORKSPACE_ID,
        [
          { key: "scored_leads_per_day", units: 1 },
          { key: "seo_credits_per_month", units: 7 },
        ],
        deps("free"),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PlanLimitError);
    expect((thrown as PlanLimitError).key).toBe("seo_credits_per_month");
    expect((thrown as PlanLimitError).limit).toBe(6);
    const usage = await readUsage(WORKSPACE_ID, deps("free"));
    expect(usage.scored_leads_per_day).toBe(0);
    expect(usage.seo_credits_per_month).toBe(0);
  });

  it("enforces a zero-included bucket as a denial without consuming other buckets", async () => {
    await expect(
      consumeCharges(
        WORKSPACE_ID,
        [
          { key: "scored_leads_per_day", units: 1 },
          { key: "deep_searches_per_month", units: 1 },
        ],
        deps("free"),
      ),
    ).rejects.toBeInstanceOf(PlanLimitError);
    expect((await readUsage(WORKSPACE_ID, deps("free"))).scored_leads_per_day).toBe(0);
  });

  it("resets daily and monthly windows independently", async () => {
    await consumeCharges(WORKSPACE_ID, [{ key: "scored_leads_per_day", units: 20 }], deps("free", DAY1));
    await consumeCharges(WORKSPACE_ID, [{ key: "seo_credits_per_month", units: 6 }], deps("free", DAY1));

    await expect(
      consumeCharges(WORKSPACE_ID, [{ key: "scored_leads_per_day", units: 1 }], deps("free", DAY1)),
    ).rejects.toBeInstanceOf(PlanLimitError);

    await consumeCharges(WORKSPACE_ID, [{ key: "scored_leads_per_day", units: 1 }], deps("free", DAY2));
    const sameMonth = await readUsage(WORKSPACE_ID, deps("free", DAY2));
    expect(sameMonth.scored_leads_per_day).toBe(1);
    expect(sameMonth.seo_credits_per_month).toBe(6);

    await expect(
      consumeCharges(WORKSPACE_ID, [{ key: "seo_credits_per_month", units: 1 }], deps("free", DAY2)),
    ).rejects.toBeInstanceOf(PlanLimitError);
    await consumeCharges(WORKSPACE_ID, [{ key: "seo_credits_per_month", units: 1 }], deps("free", NEXT_MONTH));
    expect((await readUsage(WORKSPACE_ID, deps("free", NEXT_MONTH))).seo_credits_per_month).toBe(1);
  });

  it("never lets concurrent charges overshoot a cap", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 25 }, () =>
        consumeCharges(WORKSPACE_ID, [{ key: "scored_leads_per_day", units: 1 }], deps("free")),
      ),
    );
    const allowed = results.filter((result) => result.status === "fulfilled").length;
    const denied = results.filter(
      (result) =>
        result.status === "rejected" && result.reason instanceof PlanLimitError,
    ).length;
    expect(allowed).toBe(20);
    expect(denied).toBe(5);
    expect((await readUsage(WORKSPACE_ID, deps("free"))).scored_leads_per_day).toBe(20);
  });

  it("rejects malformed charge amounts", async () => {
    await expect(
      consumeCharges(WORKSPACE_ID, [{ key: "scored_leads_per_day", units: 0 }], deps("free")),
    ).rejects.toThrow(/positive integer/);
    await expect(
      consumeCharges(WORKSPACE_ID, [{ key: "scored_leads_per_day", units: 1.5 }], deps("free")),
    ).rejects.toThrow(/positive integer/);
  });
});

describe("plan-capped paid-call gate", () => {
  it("consumes the charge before running the provider call", async () => {
    const gate: PaidCallGate = createPlanCallGate(deps("free"));
    const work = vi.fn(async () => ({ value: "ok" }));
    const value = await gate(
      {
        context: { workspaceId: WORKSPACE_ID, sourceKey: "scan:1" },
        provider: "firecrawl",
        action: "search",
        estimateUsd: 0.01,
        meter: { key: "seo_credits_per_month", units: 2 },
      },
      work,
    );
    expect(value).toBe("ok");
    expect(work).toHaveBeenCalledTimes(1);
    expect((await readUsage(WORKSPACE_ID, deps("free"))).seo_credits_per_month).toBe(2);
  });

  it("denies before calling the provider once the cap is exhausted", async () => {
    const gate = createPlanCallGate(deps("free"));
    const call = {
      context: { workspaceId: WORKSPACE_ID, sourceKey: "scan:1" },
      provider: "firecrawl",
      action: "search",
      estimateUsd: 0.01,
      meter: { key: "seo_credits_per_month" as const, units: 6 },
    };
    await gate(call, async () => ({ value: "ok" }));

    const deniedWork = vi.fn(async () => ({ value: "must-not-run" }));
    await expect(gate(call, deniedWork)).rejects.toBeInstanceOf(PlanLimitError);
    expect(deniedWork).not.toHaveBeenCalled();
    expect((await readUsage(WORKSPACE_ID, deps("free"))).seo_credits_per_month).toBe(6);
  });

  it("passes through calls with no meter or no workspace", async () => {
    const gate = createPlanCallGate(deps("free"));
    const work = vi.fn(async () => ({ value: 42 }));
    expect(
      await gate(
        {
          context: { workspaceId: WORKSPACE_ID, sourceKey: "free:1" },
          provider: "firecrawl",
          action: "search",
          estimateUsd: 0,
        },
        work,
      ),
    ).toBe(42);
    expect(
      await gate(
        {
          context: { sourceKey: "free:2" },
          provider: "firecrawl",
          action: "search",
          estimateUsd: 0,
          meter: { key: "seo_credits_per_month", units: 1 },
        },
        work,
      ),
    ).toBe(42);
    expect(work).toHaveBeenCalledTimes(2);
  });
});
