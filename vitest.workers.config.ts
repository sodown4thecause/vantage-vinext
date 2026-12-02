import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/**
 * Durable-Object lane (#17). Separate from `vitest.config.ts` on purpose:
 * these tests run inside workerd via Miniflare, need DO bindings, and must not
 * share the Node-side database global setup.
 *
 * The agent classes are bound through `test/workers/entry.ts` because their
 * production bindings are a rule-2 checkpoint — `cloudflare.config.ts` declares
 * none yet.
 */
export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./test/workers/entry.ts",
      miniflare: {
        compatibilityDate: "2026-11-07",
        compatibilityFlags: ["nodejs_compat"],
        bindings: { VANTAGE_BACKEND: "memory" },
        durableObjects: {
          FIVE_SIGNAL_SCORER: {
            className: "FiveSignalScorerAgent",
            useSQLite: true,
          },
          GTM_COLLECTOR: {
            className: "GtmCollectorAgent",
            useSQLite: true,
          },
          MORNING_DIGEST: {
            className: "MorningDigestAgent",
            useSQLite: true,
          },
          ALARM_PROBE: { className: "AlarmProbeAgent", useSQLite: true },
          WORKSPACE_ORCHESTRATOR: {
            className: "WorkspaceOrchestratorAgent",
            useSQLite: true,
          },
        },
      },
    }),
  ],
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    include: ["test/workers/**/*.test.ts"],
  },
});
