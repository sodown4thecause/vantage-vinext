import { describe, expect, it, vi } from "vitest";

import {
  TARGET_NAMES,
  assertNoSharedResources,
  resolveTarget,
} from "@/cloudflare.config";

/**
 * Issue #68 code-only slice: the staging target must be fully isolated from
 * production's job resources (fail closed on any unsuffixed/shared name) and
 * must run no scheduled work during manual dogfood. Shape checks only; they do
 * not prove a resource exists, and nothing here deploys anything.
 */
describe("deploy target resolution", () => {
  it("defaults to production", () => {
    expect(resolveTarget({})).toBe("production");
  });

  it("fails closed on an unknown target", () => {
    expect(() => resolveTarget({ VANTAGE_CF_TARGET: "prod" })).toThrow(
      /fail closed/,
    );
    expect(() => resolveTarget({ VANTAGE_CF_TARGET: "staging " })).not.toThrow();
  });
});

describe("fail-closed shared-resource guard", () => {
  it("rejects unsuffixed (shared) staging names", () => {
    expect(() =>
      assertNoSharedResources("staging", { worker: "vantage-vinext" }),
    ).toThrow(/fail closed/);
    expect(() =>
      assertNoSharedResources("staging", { queue: "vantage-scan-jobs" }),
    ).toThrow(/fail closed/);
    expect(() =>
      assertNoSharedResources("staging", { dlq: "vantage-scan-jobs-dlq" }),
    ).toThrow(/fail closed/);
    expect(() =>
      assertNoSharedResources("staging", { workflow: "vantage-scan" }),
    ).toThrow(/fail closed/);
  });

  it("accepts the declared staging names and ignores production", () => {
    expect(() =>
      assertNoSharedResources("staging", TARGET_NAMES.staging),
    ).not.toThrow();
    expect(() =>
      assertNoSharedResources("production", TARGET_NAMES.production),
    ).not.toThrow();
  });
});

describe("staging worker config shape", () => {
  it("builds a suffixed, cron-free staging worker with isolated bindings", async () => {
    vi.resetModules();
    process.env.VANTAGE_CF_TARGET = "staging";
    try {
      const mod = await import("@/cloudflare.config");
      const worker = (
        mod.default as unknown as {
          worker: {
            [k: string]: unknown;
            env?: Record<string, unknown>;
            exports?: Record<string, Record<string, unknown>>;
          };
        }
      ).worker;
      expect(worker.name).toBe("vantage-vinext-staging");
      const triggersArr = (worker.triggers ?? []) as Array<
        Record<string, unknown>
      >;
      expect(
        triggersArr.some((t) => t.type === "scheduled"),
      ).toBe(false);
      expect(triggersArr).toContainEqual(
        expect.objectContaining({
          type: "queue",
          name: "vantage-scan-jobs-staging",
          deadLetterQueue: "vantage-scan-jobs-dlq-staging",
        }),
      );
      // Isolation contract: the staging binding targets the suffixed staging
      // queue, not the shared production one (cubic P2 on PR #107).
      expect(worker.env?.SCAN_QUEUE).toEqual({
        type: "queue",
        name: "vantage-scan-jobs-staging",
      });
      // Minimal staging surface: no workflow resource or binding at all
      // (manual dogfood only; dispatch tolerates an absent SCAN_WORKFLOW).
      expect(worker.env).not.toHaveProperty("SCAN_WORKFLOW");
      expect(worker.exports).toBeUndefined();
    } finally {
      delete process.env.VANTAGE_CF_TARGET;
    }
  });
});

describe("production worker config shape (unchanged)", () => {
  it("keeps the exact production names and hourly cron", async () => {
    vi.resetModules();
    delete process.env.VANTAGE_CF_TARGET;
    const mod = await import("@/cloudflare.config");
    const worker = (
      mod.default as unknown as {
        worker: {
          [k: string]: unknown;
          env?: Record<string, unknown>;
          exports?: Record<string, Record<string, unknown>>;
        };
      }
    ).worker;
    expect(worker.name).toBe("vantage-vinext");
    const triggersArr = (worker.triggers ?? []) as Array<Record<string, unknown>>;
    expect(triggersArr).toContainEqual({
      type: "scheduled",
      schedule: "0 * * * *",
    });
    expect(triggersArr).toContainEqual(
      expect.objectContaining({
        type: "queue",
        name: "vantage-scan-jobs",
        deadLetterQueue: "vantage-scan-jobs-dlq",
      }),
    );
    // Production bindings must point at the production resources.
    expect(worker.env?.SCAN_QUEUE).toEqual({
      type: "queue",
      name: "vantage-scan-jobs",
    });
    expect(worker.env?.SCAN_WORKFLOW).toEqual({
      type: "workflow",
      name: "vantage-scan",
      worker: "vantage-vinext",
      exportName: "ScanWorkspace",
    });
    expect(worker.exports?.ScanWorkspace).toEqual(
      expect.objectContaining({ name: "vantage-scan" }),
    );
  });
});
