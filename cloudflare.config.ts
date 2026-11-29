import {
  bindings,
  defineConfig,
  defineWorker,
  exports,
  triggers,
} from "cf/config";

/**
 * One Worker, three event surfaces (issue #4):
 *
 * - `fetch`     — vinext's handler, via ./worker/index.ts
 * - `scheduled` — hourly cron that enqueues due workspace scans
 * - `queue`     — consumer for the scan jobs the cron produces
 *
 * `exports.ScanWorkspace` declares the durable Workflow form of the same job.
 * Declaring these does not create a resource: `cf` provisions them on deploy,
 * which is a rule-2 checkpoint (queue, DLQ, workflow) listed in the PR.
 *
 * Deploy targets (issue #68, code-only slice, 29 Nov reconciliation):
 * `VANTAGE_CF_TARGET=staging` selects the isolated staging target. Every
 * Worker/queue/DLQ/workflow name is "-staging"-suffixed so a staging deploy can
 * never bind to, consume, or share production's job resources, and a guard
 * fails closed if an unsuffixed (shared) name ever reaches the staging target.
 * Staging declares no scheduled trigger: the production Worker is the one
 * scheduler owner, and scheduled work stays off during manual dogfood.
 * No staging resource has been provisioned — deploying the staging target is
 * still a rule-2 checkpoint (see the slice PR's approval list).
 */
export const TARGET_NAMES = {
  production: {
    worker: "vantage-vinext",
    queue: "vantage-scan-jobs",
    dlq: "vantage-scan-jobs-dlq",
    workflow: "vantage-scan",
  },
  staging: {
    worker: "vantage-vinext-staging",
    queue: "vantage-scan-jobs-staging",
    dlq: "vantage-scan-jobs-dlq-staging",
    workflow: "vantage-scan-staging",
  },
} as const;

export type DeployTarget = keyof typeof TARGET_NAMES;

/** Return the declared trigger/export or fail closed; never silently undefined. */
function failClosed<T>(value: T | undefined | null, message: string): T {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}

export function resolveTarget(
  env: Record<string, string | undefined> = process.env,
): DeployTarget {
  const raw = env.VANTAGE_CF_TARGET?.trim().toLowerCase() || "production";
  if (raw !== "production" && raw !== "staging") {
    throw new Error(
      `fail closed: unknown VANTAGE_CF_TARGET "${raw}" (expected "production" or "staging")`,
    );
  }
  return raw;
}

/**
 * Fail closed: the staging target must never use the unsuffixed, shared
 * production names for the Worker, scan queue, DLQ, or workflow.
 */
export function assertNoSharedResources(
  target: DeployTarget,
  names: Record<string, string>,
): void {
  if (target !== "staging") return;
  for (const [key, value] of Object.entries(names)) {
    if (!value.endsWith("-staging")) {
      throw new Error(
        `fail closed: staging target must not use the unsuffixed ${key} name "${value}" (append "-staging")`,
      );
    }
  }
}

const target = resolveTarget();
const isStaging = target === "staging";
assertNoSharedResources(target, TARGET_NAMES[target]);
// defineWorker/exports infer resource names from literal types; a union of
// production and staging literals breaks that inference. The staging object
// is cast to the production name-shape (runtime values are still the fully
// suffixed staging names — enforced above by assertNoSharedResources and by
// test/staging-target-config.test.ts).
const names: typeof TARGET_NAMES.production = isStaging
  ? (TARGET_NAMES.staging as unknown as typeof TARGET_NAMES.production)
  : TARGET_NAMES.production;

// Fail closed if the cf helpers ever decline to declare the scan surfaces
// (their typings allow undefined): a silent missing queue consumer would stop
// job processing with no error anywhere else.
const scanQueueTrigger = failClosed(
  triggers.queue({
    name: names.queue,
    maxBatchSize: 10,
    maxRetries: 3,
    maxConcurrency: 2,
    deadLetterQueue: names.dlq,
  }),
  "fail closed: scan queue consumer trigger could not be declared",
);
const hourlyCronTrigger = failClosed(
  triggers.scheduled({ schedule: "0 * * * *" }),
  "fail closed: scheduled cron trigger could not be declared",
);

export default defineConfig({
  worker: defineWorker({
    name: names.worker,
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-11-07",
    compatibilityFlags: ["nodejs_compat"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    // Staging drops the cron entirely: production's Worker is the single
    // scheduler owner and staging dogfood runs scans manually only. Staging
    // still consumes its own suffixed scan queue (never the production one)
    // when jobs are pushed manually during dogfood.
    // Staging has no scheduled trigger: production ticks hourly and the due
    // query enforces the 24h per-workspace cadence; staging stays manual.
    triggers: isStaging ? [scanQueueTrigger] : [hourlyCronTrigger, scanQueueTrigger],
    // Staging declares no workflow resource: dogfood is manual and dispatch
    // prefers the queue, and lib/jobs/scan.ts treats SCAN_WORKFLOW as optional
    // (queue -> workflow -> none), so an absent staging workflow is safe.
    // Production alone owns the vantage-scan workflow (one scheduler owner).
    ...(isStaging
      ? {}
      : {
          exports: {
            ScanWorkspace: exports.workflow({
              name: names.workflow,
              schedules: "0 * * * *",
            }),
          },
        }),
    env: {
      ASSETS: bindings.assets(),
      SCAN_QUEUE: bindings.queue({ name: names.queue }),
      // Staging binds only its suffixed queue; no workflow binding.
      ...(isStaging
        ? {}
        : {
            SCAN_WORKFLOW: bindings.workflow({
              name: names.workflow,
              worker: names.worker,
              exportName: "ScanWorkspace",
            }),
          }),
    },
    // Liam, 8 Nov: Cloudflare Workers Observability replaces Sentry in this rebuild.
    // Workers Logs + Issues grouping is the error/log path, agent-facing via the
    // cloudflare-observability MCP (observability.mcp.cloudflare.com/mcp).
    //
    // The cf 1.0-beta schema today only accepts `observability: { enabled: true }`;
    // head_sampling_rate / previews.observability / issues / upload_source_maps
    // are documented here for when cf gains the full schema (Nov 2026 docs cover them):
    //   observability: { enabled: true, head_sampling_rate: 1,
    //                    logs: {enabled: true, invocation_logs: true},
    //                    issues: {enabled: true} }
    //   previews: { observability: {enabled: true, logs: {enabled: true, invocation_logs: true, persist: true},
    //                                traces: {enabled: true, head_sampling_rate: 1, persist: true}} }
    //   upload_source_maps: true — dashboard stack traces should point at our .ts files.
    observability: {
      enabled: true,
    },
    // Neon-Postgres round trips dominate request latency; Smart Placement finds
    // the region that minimises Worker<->Neon RTT automatically (Oct 2026 docs).
    placement: {
      mode: "smart",
    },
  }),
});
