import { describe, expect, it, vi } from "vitest";

import {
  TARGET_NAMES,
  assertNoSharedResources,
  resolveTarget,
} from "@/cloudflare.config";
import {
  assertStagingUrlVars,
  assertStagingWorkerShape,
  parseDeployArgs,
  requireApprovalMarker,
  requireExplicitStagingTarget,
} from "@/scripts/staging-target-preflight.mjs";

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

/**
 * OD-1 deploy command: the preflight refuses to run unless the target var is
 * explicit, the approval marker is present, the evaluated staging config is
 * the approved shape, and the URL vars point at the staging Worker. Each
 * refusal is fail-closed; the only pass is the approved config shape.
 */
describe("staging deploy preflight", () => {
  it("refuses when the target var is missing or not staging", () => {
    expect(() => requireExplicitStagingTarget({})).toThrow(/VANTAGE_CF_TARGET/);
    expect(() =>
      requireExplicitStagingTarget({ VANTAGE_CF_TARGET: "production" }),
    ).toThrow(/only deploys the staging target/);
  });

  it("accepts an explicit, trimmed staging target", () => {
    expect(requireExplicitStagingTarget({ VANTAGE_CF_TARGET: " staging " })).toBe(
      "staging",
    );
  });

  it("refuses to run without the out-of-repo approval marker", () => {
    expect(() => requireApprovalMarker({})).toThrow(
      /STAGING_DEPLOY_APPROVED/,
    );
    expect(() => requireApprovalMarker({ STAGING_DEPLOY_APPROVED: "  " })).toThrow(
      /STAGING_DEPLOY_APPROVED/,
    );
  });

  it("runs when the approval marker is set", () => {
    expect(requireApprovalMarker({ STAGING_DEPLOY_APPROVED: "1" })).toBe("1");
  });

  it("refuses an unsuffixed resource name in the staging worker shape", () => {
    expect(() =>
      assertStagingWorkerShape(
        {
          name: "vantage-vinext",
          triggers: [],
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/suffixed/);
    expect(() =>
      assertStagingWorkerShape(
        {
          name: TARGET_NAMES.staging.worker,
          triggers: [
            { type: "queue", name: "vantage-scan-jobs" },
          ],
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/scan queue consumer/);
  });

  it("refuses a cron trigger, Workflow export, or SCAN_WORKFLOW binding", () => {
    const approvedTriggers = [
      {
        type: "queue",
        name: TARGET_NAMES.staging.queue,
        deadLetterQueue: TARGET_NAMES.staging.dlq,
      },
    ];
    expect(() =>
      assertStagingWorkerShape(
        {
          name: TARGET_NAMES.staging.worker,
          triggers: [{ type: "scheduled", schedule: "0 * * * *" }, ...approvedTriggers],
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/manual-only/);
    expect(() =>
      assertStagingWorkerShape(
        {
          name: TARGET_NAMES.staging.worker,
          triggers: approvedTriggers,
          exports: { ScanWorkspace: { name: TARGET_NAMES.staging.workflow } },
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/Workflow export/);
    expect(() =>
      assertStagingWorkerShape(
        {
          name: TARGET_NAMES.staging.worker,
          triggers: approvedTriggers,
          env: { SCAN_WORKFLOW: { type: "workflow" } },
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/SCAN_WORKFLOW/);
  });

  it("refuses URL vars that are missing or point away from the staging Worker", () => {
    expect(() => assertStagingUrlVars({}, TARGET_NAMES.staging.worker)).toThrow(
      /BETTER_AUTH_URL/,
    );
    expect(() =>
      assertStagingUrlVars(
        {
          BETTER_AUTH_URL: "https://vantage-vinext.contextfor.dev",
          NEXT_PUBLIC_APP_URL: "https://vantage-vinext.contextfor.dev",
        },
        TARGET_NAMES.staging.worker,
      ),
    ).toThrow(/must point at the staging Worker/);
  });

  it("passes on the approved staging config shape with workers.dev URL vars", async () => {
    vi.resetModules();
    process.env.VANTAGE_CF_TARGET = "staging";
    try {
      const mod = await import("@/cloudflare.config");
      const worker = (
        mod.default as unknown as {
          worker: {
            [k: string]: unknown;
            env?: Record<string, unknown>;
            exports?: Record<string, unknown>;
          };
        }
      ).worker;
      expect(() =>
        assertStagingWorkerShape(worker, TARGET_NAMES.staging),
      ).not.toThrow();
      expect(() =>
        assertStagingUrlVars(
          {
            BETTER_AUTH_URL:
              "https://vantage-vinext-staging.test-account.workers.dev",
            NEXT_PUBLIC_APP_URL:
              "https://vantage-vinext-staging.test-account.workers.dev",
          },
          TARGET_NAMES.staging.worker,
        ),
      ).not.toThrow();
    } finally {
      delete process.env.VANTAGE_CF_TARGET;
    }
  });

  it("refuses unknown deploy arguments and reads the two supported flags", () => {
    expect(() => parseDeployArgs(["--dry-run"]))
      .toThrow(/unknown argument/);
    expect(parseDeployArgs(["--preflight-only"])).toEqual({
      preflightOnly: true,
      secretsFile: undefined,
    });
    expect(parseDeployArgs(["--secrets-file=.env.staging"])).toEqual({
      preflightOnly: false,
      secretsFile: ".env.staging",
    });
    expect(() => parseDeployArgs(["--secrets-file="])).toThrow(
      /secrets-file needs a path/,
    );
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
