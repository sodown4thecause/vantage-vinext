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
 */
export default defineConfig({
  worker: defineWorker({
    name: "vantage-vinext",
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-11-07",
    compatibilityFlags: ["nodejs_compat"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    triggers: [
      // One tick an hour; the due query enforces the 24h per-workspace cadence.
      triggers.scheduled({ schedule: "0 * * * *" }),
      triggers.queue({
        name: "vantage-scan-jobs",
        maxBatchSize: 10,
        maxRetries: 3,
        maxConcurrency: 2,
        deadLetterQueue: "vantage-scan-jobs-dlq",
      }),
    ],
    exports: {
      ScanWorkspace: exports.workflow({
        name: "vantage-scan",
        schedules: "0 * * * *",
      }),
    },
    env: {
      ASSETS: bindings.assets(),
      SCAN_QUEUE: bindings.queue({ name: "vantage-scan-jobs" }),
      SCAN_WORKFLOW: bindings.workflow({
        name: "vantage-scan",
        worker: "vantage-vinext",
        exportName: "ScanWorkspace",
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
