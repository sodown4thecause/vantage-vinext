#!/usr/bin/env node
/**
 * Staging deploy preflight + gated deploy command (OD-1 spec, approved 3 Dec).
 *
 * Run via tsx (see package.json scripts) so this file can evaluate the real
 * cloudflare.config.ts. `pnpm deploy:staging` refuses unless ALL of:
 *
 *   1. VANTAGE_CF_TARGET is set explicitly to "staging" — unset means
 *      production, so the command never relies on the default;
 *   2. STAGING_DEPLOY_APPROVED is set in the deploy environment. The approval
 *      marker lives outside the repo: merging this command can never enable a
 *      deploy on its own;
 *   3. the evaluated staging config is the approved shape — every resource
 *      name -staging-suffixed, no cron trigger, no Workflow resource or
 *      SCAN_WORKFLOW binding;
 *   4. the staging URL vars point at the staging Worker's workers.dev host.
 *
 * It then prints the exact resource delta it is about to create or update,
 * builds via `pnpm build`, and deploys with `cf deploy --prebuilt` (confirmed
 * against cf 1.0.0-beta.28's own help: `--prebuilt` deploys existing Build
 * Output without rebuilding; `--provision` stays at its default so the first
 * deploy creates the staging queue and DLQ). Values of secrets are never read
 * or printed: they reach the Worker through cf's --secrets-file only.
 */

import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const REFUSAL_PREFIX = "Refusing staging dogfood deploy: ";

function refuse(message) {
  console.error(REFUSAL_PREFIX + message);
  process.exitCode = 1;
}

/**
 * The staging target must be opted into explicitly. resolveTarget() in
 * cloudflare.config.ts defaults to production; a deploy command must never
 * inherit that default.
 */
export function requireExplicitStagingTarget(env = process.env) {
  const raw = env.VANTAGE_CF_TARGET?.trim().toLowerCase();
  if (!raw) {
    throw new Error(
      'VANTAGE_CF_TARGET must be set explicitly to "staging" (unset defaults to production)',
    );
  }
  if (raw !== "staging") {
    throw new Error(
      `VANTAGE_CF_TARGET is "${raw}"; this command only deploys the staging target`,
    );
  }
  return raw;
}

/**
 * Approval marker held outside the repo. The repo alone can never deploy:
 * merging this command or PR does not enable deploys.
 */
export function requireApprovalMarker(env = process.env) {
  const marker = env.STAGING_DEPLOY_APPROVED?.trim();
  if (!marker) {
    throw new Error(
      "approval marker STAGING_DEPLOY_APPROVED is not set in your environment " +
        "(it is held outside the repo, so merging code never enables a deploy)",
    );
  }
  return marker;
}

/**
 * Fail closed unless the evaluated staging Worker is exactly the approved
 * shape: suffixed names, one manual queue consumer, no cron, no Workflow.
 * `expected` comes from the imported config's TARGET_NAMES.staging so the
 * expected names are never duplicated here.
 */
export function assertStagingWorkerShape(worker, expected) {
  const refusals = [];

  if (worker.name !== expected.worker) {
    refusals.push(
      `worker name is "${worker.name}", expected the suffixed "${expected.worker}"`,
    );
  }

  const triggers = worker.triggers ?? [];
  if (triggers.some((trigger) => trigger.type === "scheduled")) {
    refusals.push(
      "a scheduled cron trigger is declared (staging is manual-only; production owns scheduling)",
    );
  }
  const queueTrigger = triggers.find((trigger) => trigger.type === "queue");
  if (
    !queueTrigger ||
    queueTrigger.name !== expected.queue ||
    queueTrigger.deadLetterQueue !== expected.dlq
  ) {
    refusals.push(
      `the scan queue consumer must target "${expected.queue}" with deadLetterQueue "${expected.dlq}"`,
    );
  }

  if (worker.exports && Object.keys(worker.exports).length > 0) {
    refusals.push(
      "a Workflow export is declared (staging declares none; production owns the workflow)",
    );
  }
  if (worker.env?.SCAN_WORKFLOW) {
    refusals.push(
      "a SCAN_WORKFLOW binding is declared (staging binds only ASSETS and its suffixed SCAN_QUEUE)",
    );
  }
  const scanQueueBinding = worker.env?.SCAN_QUEUE;
  if (
    !scanQueueBinding ||
    scanQueueBinding.name !== expected.queue ||
    scanQueueBinding.type !== "queue"
  ) {
    refusals.push(
      `the SCAN_QUEUE binding must target the suffixed queue "${expected.queue}"`,
    );
  }

  if (refusals.length > 0) {
    throw new Error(refusals.join("; "));
  }
}

/**
 * Staging URL vars are required at deploy and must point at the staging
 * Worker's default workers.dev host (the approved route decision). Values are
 * uploaded as Worker vars via cf's --secrets-file; only their hosts are
 * validated here, never printed values.
 */
export function assertStagingUrlVars(env = process.env, workerName) {
  const refusals = [];
  for (const name of ["BETTER_AUTH_URL", "NEXT_PUBLIC_APP_URL"]) {
    const raw = env[name]?.trim();
    if (!raw) {
      refusals.push(
        `${name} is required at deploy and must point at the staging Worker`,
      );
      continue;
    }
    let url;
    try {
      url = new URL(raw);
    } catch {
      refusals.push(`${name} is not a valid URL`);
      continue;
    }
    const pointsAtStagingWorker =
      url.hostname.startsWith(`${workerName}.`) &&
      url.hostname.endsWith(".workers.dev");
    if (!pointsAtStagingWorker) {
      refusals.push(
        `${name} must point at the staging Worker's default workers.dev host ` +
          `(${workerName}.<account>.workers.dev); got "${url.hostname}"`,
      );
    }
  }
  if (refusals.length > 0) {
    throw new Error(refusals.join("; "));
  }
}

/** Only two flags exist; anything else is refused (typo safety). */
export function parseDeployArgs(argv) {
  const parsed = { preflightOnly: false, secretsFile: undefined };
  for (const arg of argv) {
    if (arg === "--preflight-only") {
      parsed.preflightOnly = true;
      continue;
    }
    if (arg.startsWith("--secrets-file=")) {
      const value = arg.slice("--secrets-file=".length);
      if (!value) {
        throw new Error("--secrets-file needs a path");
      }
      parsed.secretsFile = value;
      continue;
    }
    throw new Error(
      `unknown argument "${arg}" (supported: --preflight-only, --secrets-file=<path>)`,
    );
  }
  return parsed;
}

/**
 * How to spawn a command on this OS. On Windows pnpm is pnpm.cmd, which
 * spawnSync can only run through a shell, so the arguments are quoted here.
 */
export function spawnPlan(command, platform = process.platform) {
  if (platform !== "win32") {
    return { file: command[0], args: command.slice(1), shell: false };
  }
  const line = command
    .map((arg) => {
      if (/^[\w.:=\\/-]+$/.test(arg)) return arg;
      // cmd.exe still expands %VAR% inside quotes, and a quote would end them.
      if (/["%]/.test(arg)) {
        throw new Error(`cannot pass "${arg}" to the Windows shell; rename the path`);
      }
      return `"${arg}"`;
    })
    .join(" ");
  return { file: line, args: [], shell: true };
}

function runOrStop(command, failure) {
  const { file, args, shell } = spawnPlan(command);
  const result = spawnSync(file, args, { stdio: "inherit", shell });
  if (result.error) {
    console.error(REFUSAL_PREFIX + `could not run "${command.join(" ")}": ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(REFUSAL_PREFIX + failure);
    process.exit(result.status ?? 1);
  }
}

function printResourceDelta(worker, names, args) {
  const triggers = worker.triggers ?? [];
  console.log("Staging deploy — resource delta (what will be created or updated):");
  console.log(`  Worker:            ${worker.name} (entry ${worker.entrypoint ?? "./worker/index.ts"})`);
  console.log(`  Scan queue:        ${names.queue}`);
  console.log(`  Dead-letter queue: ${names.dlq}`);
  console.log(`  Workflow:          none (staging is manual-only)`);
  console.log(`  Cron trigger:      none (staging is manual-only)`);
  console.log(`  Declared triggers: ${triggers.map((trigger) => trigger.type).join(", ")}`);
  console.log(`  Bindings:          ${Object.keys(worker.env ?? {}).join(", ")}`);
  console.log(`  Observability:     enabled; placement: smart`);
  console.log(`  Route:             default ${worker.name}.<account>.workers.dev (no DNS change)`);
  if (args.secretsFile) {
    console.log(
      `  Secrets file:      ${args.secretsFile} (values are never read or printed by this command)`,
    );
  }
  console.log(
    "  cf deploy --provision (its default) creates the staging queue and DLQ on first deploy.",
  );
  console.log("");
}

export async function main(argv = process.argv.slice(2)) {
  // Unchanged policy: a generic (unsuffixed) deploy stays impossible.
  if (argv.includes("--generic-deploy")) {
    refuse(
      "generic deploy is disabled; only the staging target can deploy, and only with its own checks and approval marker",
    );
    return;
  }

  try {
    const args = parseDeployArgs(argv);
    requireExplicitStagingTarget();
    requireApprovalMarker();

    // Imports the real config under tsx; the module itself fail-closes on any
    // unsuffixed staging name via assertNoSharedResources.
    const config = await import("../cloudflare.config.ts");
    const worker = config.default.worker;
    const names = config.TARGET_NAMES.staging;

    assertStagingWorkerShape(worker, names);
    assertStagingUrlVars(process.env, names.worker);

    printResourceDelta(worker, names, args);
    if (args.preflightOnly) {
      console.log("Preflight passed (—preflight-only): nothing was built or deployed.");
      return;
    }

    runOrStop(["pnpm", "build"], "build failed; nothing was deployed");
    const cfArgs = ["exec", "cf", "deploy", "--prebuilt"];
    if (args.secretsFile) {
      cfArgs.push(`--secrets-file=${args.secretsFile}`);
    }
    console.log(`Deploying with: ${["pnpm", ...cfArgs].join(" ")}`);
    runOrStop(["pnpm", ...cfArgs], "deploy failed; check Workers Observability on the staging Worker");
  } catch (error) {
    refuse(error?.message ?? String(error));
  }
}

const invoked = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (invoked === import.meta.url || invoked.endsWith("/staging-target-preflight.mjs")) {
  main();
}
