import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "vantage-vinext",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-11-07",
    compatibilityFlags: ["nodejs_compat"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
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
