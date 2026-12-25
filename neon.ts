import { defineConfig } from "@neon/config/v1";

// Learning-loop schedules depend on pending migrations 0014-0015; enable them
// only after those tables/views exist on the target branch.
const learningSchedules = process.env.VANTAGE_LEARNING_SCHEDULES === "on";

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
    calibrate: {
      name: "Nightly gate threshold calibration",
      source: "functions/calibrate.ts",
      env: {
        CLIENT_ZERO_WORKSPACE_ID: { value: process.env.CLIENT_ZERO_WORKSPACE_ID, required: true },
      },
    },
    learningdrift: {
      name: "Weekly learning drift report",
      source: "functions/learningdrift.ts",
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
    ...(learningSchedules
      ? {
          "nightly-calibrate": {
            type: "schedule", function: "calibrate", functionPath: "/run", cron: "15 0 * * *",
          },
          "weekly-learning-drift": {
            type: "schedule", function: "learningdrift", functionPath: "/run", cron: "30 0 * * 1",
          },
        }
      : {}),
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
