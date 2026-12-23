import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  auth: false,
  aiGateway: true,
  functions: {
    evalreplay: { name: "Offline evaluation replay", source: "functions/evalreplay.ts" },
    clientzerostats: {
      name: "Client Zero scan report",
      source: "functions/clientzerostats.ts",
      env: {
        CLIENT_ZERO_WORKSPACE_ID: { value: process.env.CLIENT_ZERO_WORKSPACE_ID, required: true },
      },
    },
  },
  triggers: {
    "nightly-eval": {
      type: "schedule", function: "evalreplay", functionPath: "/run", cron: "10 0 * * *",
    },
    "daily-client-zero": {
      type: "schedule", function: "clientzerostats", functionPath: "/run", cron: "20 0 * * *",
    },
  },
  // Branch policy: per-branch tuning
  branch: (branch) => {
    if (branch.isDefault) {
      // Default branch: no overrides, uses project defaults
      return {};
    }
    if (!branch.exists) {
      // New non-default branches: auto-expire
      // Run `neon checkout <name>` to create a new branch with these settings
      return { ttl: "7d" };
    }
    // Existing branch: no changes
    return {};
  },
});
