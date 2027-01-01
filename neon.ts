import { defineConfig } from "@neon/config/v1";
import { BUDGET_PROVIDERS } from "./lib/experiments/types";

// Learning-loop schedules depend on pending migrations 0014-0015; enable them
// only after those tables/views exist on the target branch.
const learningSchedules = process.env.VANTAGE_LEARNING_SCHEDULES === "on";
// Experiment-loop schedules depend on pending migrations 0019-0020.
const experimentSchedules = process.env.VANTAGE_EXPERIMENT_SCHEDULES === "on";
// The expert guidance schedule depends on pending migrations 0019 and 0021.
const guidanceSchedule = process.env.VANTAGE_GUIDANCE_SCHEDULE === "on";

// The usage check and usage billing depend on pending migrations 0010 and 0024.
const usageSchedule = process.env.VANTAGE_USAGE_SCHEDULE === "on";

const workspaceEnv = {
  CLIENT_ZERO_WORKSPACE_ID: { value: process.env.CLIENT_ZERO_WORKSPACE_ID, required: true },
};
const tregEnv = { TREG_TOKEN: { value: process.env.TREG_TOKEN, required: false as const } };
// Optional per-provider overrides; they can only lower a daily limit.
const budgetEnv = Object.fromEntries(BUDGET_PROVIDERS.map((provider) => {
  const key = `VANTAGE_BUDGET_${provider.toUpperCase()}`;
  return [key, { value: process.env[key], required: false as const }];
}));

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
    experimentrunner: {
      name: "Experiment runner",
      source: "functions/experimentrunner.ts",
      env: { ...workspaceEnv, ...tregEnv, ...budgetEnv },
    },
    budgetguard: {
      name: "Provider budget guard",
      source: "functions/budgetguard.ts",
      env: {
        ...workspaceEnv,
        ...budgetEnv,
        FIRECRAWL_CREDIT_USD: { value: process.env.FIRECRAWL_CREDIT_USD, required: false },
      },
    },
    routineingest: {
      name: "Routine result ingest",
      source: "functions/routineingest.ts",
      env: workspaceEnv,
    },
    icpsignaldigest: {
      name: "ICP signal digest",
      source: "functions/icpsignaldigest.ts",
      env: workspaceEnv,
    },
    gscopportunities: {
      name: "Search Console opportunities",
      source: "functions/gscopportunities.ts",
    },
    competitorwatch: {
      name: "Competitor page watch",
      source: "functions/competitorwatch.ts",
      env: { ...workspaceEnv, ...tregEnv, ...budgetEnv },
    },
    experimentreport: {
      name: "Daily experiment report",
      source: "functions/experimentreport.ts",
      env: workspaceEnv,
    },
    tregusage: {
      name: "Provider usage check and billing",
      source: "functions/tregusage.ts",
      env: {
        ...tregEnv,
        TREG_ORG_ID: { value: process.env.TREG_ORG_ID, required: false },
        POLAR_USAGE_BILLING_ENABLED: { value: process.env.POLAR_USAGE_BILLING_ENABLED, required: false },
        POLAR_USAGE_BILLING_START: { value: process.env.POLAR_USAGE_BILLING_START, required: false },
        POLAR_ACCESS_TOKEN: { value: process.env.POLAR_ACCESS_TOKEN, required: false },
        POLAR_SERVER: { value: process.env.POLAR_SERVER, required: false },
      },
    },
    expertguidance: {
      name: "Expert guidance library",
      source: "functions/expertguidance.ts",
      env: {
        ...workspaceEnv,
        ...budgetEnv,
        ...tregEnv,
        FIRECRAWL_API_KEY: { value: process.env.FIRECRAWL_API_KEY, required: false },
        FIRECRAWL_CREDIT_USD: { value: process.env.FIRECRAWL_CREDIT_USD, required: false },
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
    ...(experimentSchedules
      ? {
          "experiment-runner": {
            type: "schedule", function: "experimentrunner", functionPath: "/run", cron: "40 1-19/2 * * *",
          },
          "budget-guard": {
            type: "schedule", function: "budgetguard", functionPath: "/run", cron: "5 * * * *",
          },
          "routine-ingest": {
            type: "schedule", function: "routineingest", functionPath: "/run", cron: "25 * * * *",
          },
          "icp-signal-digest": {
            type: "schedule", function: "icpsignaldigest", functionPath: "/run", cron: "35 0 * * *",
          },
          "gsc-opportunities": {
            type: "schedule", function: "gscopportunities", functionPath: "/run", cron: "45 0 * * 1",
          },
          "competitor-watch": {
            type: "schedule", function: "competitorwatch", functionPath: "/run", cron: "15 1 * * 1",
          },
          "experiment-report": {
            type: "schedule", function: "experimentreport", functionPath: "/run", cron: "50 0 * * *",
          },
        }
      : {}),
    ...(usageSchedule
      ? {
          "treg-usage": {
            type: "schedule", function: "tregusage", functionPath: "/run", cron: "10 3 * * *",
          },
        }
      : {}),
    ...(guidanceSchedule
      ? {
          "expert-guidance": {
            type: "schedule", function: "expertguidance", functionPath: "/run", cron: "20 2 * * *",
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
