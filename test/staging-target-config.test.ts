import { describe, expect, it, vi } from "vitest";

import {
  TARGET_NAMES,
  assertNoSharedResources,
  resolveTarget,
} from "@/cloudflare.config";
import {
  assertNoSecretEnvConflicts,
  assertRequiredSecretKeys,
  assertStagingUrlVars,
  assertStagingWorkerShape,
  computeApprovalToken,
  formatResourceDelta,
  parseDeployArgs,
  parseSecretsContent,
  requireApprovalMarker,
  requireExplicitStagingTarget,
} from "@/scripts/staging-target-preflight.mjs";

/**
 * Issue #68: the staging target must be fully isolated from production's job
 * resources (fail closed on any unsuffixed/shared name) and must run no
 * scheduled work during manual dogfood. Shape checks only; they do not prove a
 * resource exists, and nothing here deploys anything.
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

function approvedStagingWorker() {
  return {
    name: TARGET_NAMES.staging.worker,
    triggers: [
      {
        type: "queue",
        name: TARGET_NAMES.staging.queue,
        maxBatchSize: 10,
        maxRetries: 3,
        maxConcurrency: 2,
        deadLetterQueue: TARGET_NAMES.staging.dlq,
      },
    ],
    env: {
      ASSETS: { type: "assets" },
      SCAN_QUEUE: { type: "queue", name: TARGET_NAMES.staging.queue },
    },
  };
}

/**
 * OD-1 deploy command: the preflight refuses to run unless the target var is
 * explicit, the working tree is clean, the approval token matches HEAD +
 * evaluated config, the evaluated staging config is exactly the approved
 * allowlist shape, secrets are valid, and URL vars point at the staging Worker.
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

  it("refuses to run without the out-of-repo approval token", () => {
    expect(() => requireApprovalMarker({}, "expected-token")).toThrow(
      /STAGING_DEPLOY_APPROVED/,
    );
    expect(() =>
      requireApprovalMarker({ STAGING_DEPLOY_APPROVED: "  " }, "expected-token"),
    ).toThrow(/STAGING_DEPLOY_APPROVED/);
  });

  it("refuses an approval marker that does not match the deterministic token", () => {
    expect(() =>
      requireApprovalMarker({ STAGING_DEPLOY_APPROVED: "1" }, "expected-token"),
    ).toThrow(/does not match the approval token/);
  });

  it("runs when the approval marker equals the expected token", () => {
    expect(
      requireApprovalMarker(
        { STAGING_DEPLOY_APPROVED: "expected-token" },
        "expected-token",
      ),
    ).toBe("expected-token");
  });

  it("derives the approval token deterministically from HEAD + canonical config", () => {
    const head = "a".repeat(40);
    const first = approvedStagingWorker();
    const reordered = {
      env: {
        SCAN_QUEUE: { name: TARGET_NAMES.staging.queue, type: "queue" },
        ASSETS: { type: "assets" },
      },
      triggers: first.triggers,
      name: first.name,
    };
    const changedConfig = {
      ...first,
      triggers: [{ ...first.triggers[0], maxRetries: 4 }],
    };

    const token = computeApprovalToken(head, first);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(computeApprovalToken(head, reordered)).toBe(token);
    expect(computeApprovalToken("b".repeat(40), first)).not.toBe(token);
    expect(computeApprovalToken(head, changedConfig)).not.toBe(token);
  });

  it("accepts the exact approved staging worker shape", () => {
    expect(() =>
      assertStagingWorkerShape(approvedStagingWorker(), TARGET_NAMES.staging),
    ).not.toThrow();
  });

  it("rejects a non-suffixed worker name", () => {
    expect(() =>
      assertStagingWorkerShape(
        { ...approvedStagingWorker(), name: "vantage-vinext" },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/suffixed/);
  });

  it("rejects a second queue consumer trigger", () => {
    const worker = approvedStagingWorker();
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          triggers: [...worker.triggers, { ...worker.triggers[0] }],
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/exactly one trigger/);
  });

  it("rejects a production queue trigger or different queue settings", () => {
    const worker = approvedStagingWorker();
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          triggers: [
            {
              ...worker.triggers[0],
              name: TARGET_NAMES.production.queue,
            },
          ],
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/scan queue consumer/);
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          triggers: [{ ...worker.triggers[0], maxBatchSize: 99 }],
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/scan queue consumer/);
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          triggers: [
            { ...worker.triggers[0], deadLetterQueue: TARGET_NAMES.production.dlq },
          ],
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/scan queue consumer/);
  });

  it("rejects a scheduled trigger", () => {
    const worker = approvedStagingWorker();
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          triggers: [{ type: "scheduled", schedule: "0 * * * *" }, ...worker.triggers],
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/manual-only/);
  });

  it("rejects an unknown trigger type", () => {
    const worker = approvedStagingWorker();
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          triggers: [{ type: "webhook", name: "extra" }, ...worker.triggers],
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/unknown trigger/);
  });

  it("rejects a Workflow export", () => {
    expect(() =>
      assertStagingWorkerShape(
        {
          ...approvedStagingWorker(),
          exports: { ScanWorkspace: { name: TARGET_NAMES.staging.workflow } },
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/Workflow export/);
  });

  it("rejects a SCAN_WORKFLOW binding or any extra binding", () => {
    const worker = approvedStagingWorker();
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          env: { ...worker.env, SCAN_WORKFLOW: { type: "workflow" } },
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/SCAN_WORKFLOW/);
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          env: { ...worker.env, EXTRA: { type: "kv" } },
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/unexpected staging env binding/);
  });

  it("rejects missing or malformed env bindings", () => {
    const worker = approvedStagingWorker();
    expect(() =>
      assertStagingWorkerShape(
        { ...worker, env: { SCAN_QUEUE: worker.env.SCAN_QUEUE } },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/missing staging env binding/);
    expect(() =>
      assertStagingWorkerShape(
        { ...worker, env: { ...worker.env, ASSETS: { type: "static" } } },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/ASSETS binding/);
  });

  it("rejects a production or otherwise wrong SCAN_QUEUE binding", () => {
    const worker = approvedStagingWorker();
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          env: {
            ...worker.env,
            SCAN_QUEUE: {
              type: "queue",
              name: TARGET_NAMES.production.queue,
            },
          },
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/SCAN_QUEUE binding must target only the suffixed queue/);
    expect(() =>
      assertStagingWorkerShape(
        {
          ...worker,
          env: {
            ...worker.env,
            SCAN_QUEUE: {
              type: "queue",
              name: TARGET_NAMES.staging.queue,
              extra: true,
            },
          },
        },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/SCAN_QUEUE binding/);
  });

  it.each(["domains", "routes", "tailConsumers", "unsafe"])(
    "rejects forbidden %s field",
    (field) => {
      expect(() =>
        assertStagingWorkerShape(
          { ...approvedStagingWorker(), [field]: [{ pattern: "*" }] },
          TARGET_NAMES.staging,
        ),
      ).toThrow(new RegExp(field));
    },
  );

  it("rejects unknown top-level worker fields", () => {
    expect(() =>
      assertStagingWorkerShape(
        { ...approvedStagingWorker(), durableObjects: { JOBS: {} } },
        TARGET_NAMES.staging,
      ),
    ).toThrow(/unexpected top-level staging worker field/);
  });

  it("refuses URL vars that are missing, non-https, or point away from the staging Worker", () => {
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
    expect(() =>
      assertStagingUrlVars(
        {
          BETTER_AUTH_URL: "http://vantage-vinext-staging.test-account.workers.dev",
          NEXT_PUBLIC_APP_URL:
            "https://vantage-vinext-staging.test-account.workers.dev",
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

  it("refuses unknown deploy arguments, ignores one leading --, and reads supported flags", () => {
    expect(() => parseDeployArgs(["--dry-run"])).toThrow(/unknown argument/);
    expect(parseDeployArgs(["--preflight-only"])).toEqual({
      preflightOnly: true,
      secretsFile: undefined,
    });
    expect(parseDeployArgs(["--secrets-file=.env.staging"])).toEqual({
      preflightOnly: false,
      secretsFile: ".env.staging",
    });
    expect(parseDeployArgs(["--", "--secrets-file=.env.staging"])).toEqual({
      preflightOnly: false,
      secretsFile: ".env.staging",
    });
    expect(parseDeployArgs(["--", "--preflight-only"])).toEqual({
      preflightOnly: true,
      secretsFile: undefined,
    });
    expect(() => parseDeployArgs(["--", "--", "--preflight-only"])).toThrow(
      /unknown argument/,
    );
    expect(() => parseDeployArgs(["--secrets-file="])).toThrow(
      /secrets-file needs a path/,
    );
  });
});

describe("staging secrets file validation", () => {
  it("parses JSON and .env formats", () => {
    expect(
      parseSecretsContent(
        JSON.stringify({ DATABASE_URL: "postgres://db", AUTH_SECRET: "s" }),
      ),
    ).toEqual({ DATABASE_URL: "postgres://db", AUTH_SECRET: "s" });
    expect(
      parseSecretsContent(
        [
          "# comment",
          "export DATABASE_URL='postgres://db'",
          'AUTH_SECRET="secret value"',
          "",
        ].join("\n"),
      ),
    ).toEqual({
      DATABASE_URL: "postgres://db",
      AUTH_SECRET: "secret value",
    });
  });

  it("rejects malformed, duplicate, empty, and non-string JSON values", () => {
    expect(() => parseSecretsContent("not a pair")).toThrow(/invalid line/);
    expect(() => parseSecretsContent("A=1\nA=2")).toThrow(/more than once/);
    expect(() => parseSecretsContent("")).toThrow(/empty/);
    expect(() => parseSecretsContent('{"A": 1}')).toThrow(/must be a string/);
  });

  it("requires DATABASE_URL, an auth secret, and both URL vars", () => {
    expect(() =>
      assertRequiredSecretKeys({
        DATABASE_URL: "postgres://db",
        BETTER_AUTH_URL: "https://vantage-vinext-staging.a.workers.dev",
        NEXT_PUBLIC_APP_URL: "https://vantage-vinext-staging.a.workers.dev",
      }),
    ).toThrow(/BETTER_AUTH_SECRET or AUTH_SECRET/);
    expect(() =>
      assertRequiredSecretKeys({
        AUTH_SECRET: "s",
        BETTER_AUTH_URL: "https://vantage-vinext-staging.a.workers.dev",
        NEXT_PUBLIC_APP_URL: "https://vantage-vinext-staging.a.workers.dev",
      }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      assertRequiredSecretKeys({
        DATABASE_URL: "postgres://db",
        AUTH_SECRET: "s",
        BETTER_AUTH_URL: "https://vantage-vinext-staging.a.workers.dev",
      }),
    ).toThrow(/NEXT_PUBLIC_APP_URL/);
    expect(
      assertRequiredSecretKeys({
        DATABASE_URL: "postgres://db",
        AUTH_SECRET: "s",
        BETTER_AUTH_URL: "https://vantage-vinext-staging.a.workers.dev",
        NEXT_PUBLIC_APP_URL: "https://vantage-vinext-staging.a.workers.dev",
      }),
    ).toEqual([
      "AUTH_SECRET",
      "BETTER_AUTH_URL",
      "DATABASE_URL",
      "NEXT_PUBLIC_APP_URL",
    ]);
  });

  it("refuses secrets-file keys that are also set in process.env", () => {
    expect(() =>
      assertNoSecretEnvConflicts(
        { DATABASE_URL: "postgres://file", INVITE_REQUIRED: "true" },
        { DATABASE_URL: "postgres://shell", OTHER: "x" },
      ),
    ).toThrow(/DATABASE_URL.*process\.env/);
    expect(() =>
      assertNoSecretEnvConflicts(
        { DATABASE_URL: "postgres://file" },
        { OTHER: "x" },
      ),
    ).not.toThrow();
  });
});

describe("resource delta printing", () => {
  it("derives queue, DLQ, triggers, bindings, observability and placement from config", () => {
    const worker = {
      ...approvedStagingWorker(),
      entrypoint: "./custom/entry.ts",
      observability: { enabled: false },
      placement: { mode: "off" },
    };
    const delta = formatResourceDelta(
      worker,
      { secretsFile: "/tmp/staging.env" },
      {
        DATABASE_URL: "postgres://db",
        AUTH_SECRET: "s",
        BETTER_AUTH_URL: "https://vantage-vinext-staging.a.workers.dev",
        NEXT_PUBLIC_APP_URL: "https://vantage-vinext-staging.a.workers.dev",
      },
    );

    expect(delta).toContain("Worker:            vantage-vinext-staging (entry ./custom/entry.ts)");
    expect(delta).toContain("Scan queue:        vantage-scan-jobs-staging");
    expect(delta).toContain("Dead-letter queue: vantage-scan-jobs-dlq-staging");
    expect(delta).toContain("queue:vantage-scan-jobs-staging (batch 10, retries 3, concurrency 2, dlq vantage-scan-jobs-dlq-staging)");
    expect(delta).toContain("Bindings:          ASSETS, SCAN_QUEUE");
    expect(delta).toContain('Observability:     {"enabled":false}');
    expect(delta).toContain('Placement:         {"mode":"off"}');
    expect(delta).toContain("keys: AUTH_SECRET, BETTER_AUTH_URL, DATABASE_URL, NEXT_PUBLIC_APP_URL");
    expect(delta).not.toContain("postgres://db");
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
