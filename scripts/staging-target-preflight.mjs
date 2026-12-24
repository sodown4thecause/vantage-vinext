#!/usr/bin/env node
/**
 * Staging deploy preflight + gated deploy command (OD-1 spec, approved 3 Dec).
 *
 * Run via tsx (see package.json scripts) so this file can evaluate the real
 * cloudflare.config.ts. `pnpm deploy:staging` refuses unless ALL of:
 *
 *   1. VANTAGE_CF_TARGET is set explicitly to "staging" — unset means
 *      production, so the command never relies on the default;
 *   2. the working tree is clean, so the approval token matches the commit
 *      that will actually be built and deployed;
 *   3. STAGING_DEPLOY_APPROVED equals the deterministic token derived from
 *      HEAD SHA + the canonical evaluated staging config (printed by preflight).
 *      This is a typo/configuration guard, not the only authorization;
 *   4. the evaluated staging Worker is exactly the approved shape — exact
 *      worker name, exactly one queue trigger deep-equal to the staging queue
 *      settings, no scheduled trigger, no exports/domains/routes/tailConsumers/
 *      unsafe, and env keys exactly ASSETS + SCAN_QUEUE targeting the suffixed
 *      staging queue;
 *   5. deploy mode has an existing readable --secrets-file (JSON or .env) with
 *      the required key names and no overlap with process.env; URL vars come
 *      from the secrets file when present and must point at the staging
 *      Worker's default workers.dev host.
 *
 * It then prints the resource delta derived from the evaluated config, builds
 * via `pnpm build`, and deploys with `cf deploy --prebuilt` (confirmed against
 * cf 1.0.0-beta.28's own help: `--prebuilt` deploys existing Build Output
 * without rebuilding; `--provision` stays at its default so the first deploy
 * creates the staging queue and DLQ). Secret values are never printed: only
 * key names and validated hosts appear in output.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const REFUSAL_PREFIX = "Refusing staging dogfood deploy: ";

const APPROVAL_TOKEN_VERSION = "staging-deploy-v1";
const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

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
 * Deterministic approval token over HEAD SHA + canonical evaluated config.
 * It is a typo/configuration guard (proves the operator approved this exact
 * commit and config), not the only authorization: the environment marker still
 * lives outside the repo and the operator still gives the go.
 */
export function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computeApprovalToken(headSha, evaluatedConfig) {
  const sha = String(headSha ?? "").trim();
  if (!/^[0-9a-f]{40,64}$/i.test(sha)) {
    throw new Error("cannot compute approval token without a valid HEAD SHA");
  }
  return createHash("sha256")
    .update(
      `${APPROVAL_TOKEN_VERSION}\n${sha}\n${canonicalJson(evaluatedConfig)}`,
    )
    .digest("hex");
}

/**
 * Approval marker held outside the repo. The repo alone can never deploy:
 * merging this command or PR does not enable deploys. The marker must equal
 * the token preflight prints for this HEAD + evaluated staging config.
 */
export function requireApprovalMarker(env = process.env, expectedToken) {
  if (!expectedToken) {
    throw new Error(
      "internal error: expected approval token was not computed",
    );
  }
  const marker = env.STAGING_DEPLOY_APPROVED?.trim();
  if (!marker) {
    throw new Error(
      "approval marker STAGING_DEPLOY_APPROVED is not set in your environment " +
        "(set it to the approval token printed by preflight; merging code never enables a deploy)",
    );
  }
  if (marker !== expectedToken) {
    throw new Error(
      `STAGING_DEPLOY_APPROVED does not match the approval token for this HEAD commit and evaluated staging config ` +
        `(expected ${expectedToken}); rerun preflight to get the current token`,
    );
  }
  return marker;
}

export function readGitState(root = repositoryRoot) {
  const run = (args) => {
    const result = spawnSync("git", ["-C", root, ...args], {
      encoding: "utf8",
    });
    if (result.error) {
      throw new Error(`could not run git: ${result.error.message}`);
    }
    if (result.status !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`,
      );
    }
    return result.stdout;
  };
  const headSha = run(["rev-parse", "HEAD"]).trim();
  if (!/^[0-9a-f]{40,64}$/i.test(headSha)) {
    throw new Error("could not determine HEAD commit SHA");
  }
  const status = run(["status", "--porcelain", "--untracked-files=normal"]);
  return { headSha, dirty: status.trim().length > 0 };
}

/** The one approved staging queue trigger, including every queue setting. */
export function expectedStagingQueueTrigger(expected) {
  return {
    type: "queue",
    name: expected.queue,
    maxBatchSize: 10,
    maxRetries: 3,
    maxConcurrency: 2,
    deadLetterQueue: expected.dlq,
  };
}

const ALLOWED_STAGING_WORKER_KEYS = new Set([
  "name",
  "entrypoint",
  "compatibilityDate",
  "compatibilityFlags",
  "assets",
  "triggers",
  "env",
  "observability",
  "placement",
]);

const FORBIDDEN_STAGING_WORKER_KEYS = [
  "exports",
  "domains",
  "routes",
  "tailConsumers",
  "unsafe",
];

/**
 * Exact allowlist over the evaluated staging Worker. Anything beyond the
 * approved name, single staging queue trigger, ASSETS + suffixed SCAN_QUEUE
 * env, and known non-resource fields fails closed.
 */
export function assertStagingWorkerShape(worker, expected) {
  if (!worker || typeof worker !== "object" || Array.isArray(worker)) {
    throw new Error("evaluated staging worker config is not an object");
  }
  const refusals = [];

  for (const key of Object.keys(worker)) {
    if (FORBIDDEN_STAGING_WORKER_KEYS.includes(key)) {
      if (worker[key] !== undefined) {
        if (key === "exports") {
          refusals.push(
            "a Workflow export is declared (staging declares none; production owns the workflow)",
          );
        } else {
          refusals.push(
            `"${key}" is declared (staging allows no ${key})`,
          );
        }
      }
      continue;
    }
    if (!ALLOWED_STAGING_WORKER_KEYS.has(key)) {
      refusals.push(
        `unexpected top-level staging worker field "${key}" (only the approved allowlist is allowed)`,
      );
    }
  }

  if (worker.name !== expected.worker) {
    refusals.push(
      `worker name is "${worker.name}", expected the suffixed "${expected.worker}"`,
    );
  }

  const triggers = Array.isArray(worker.triggers) ? worker.triggers : [];
  if (!Array.isArray(worker.triggers)) {
    refusals.push("triggers must be an array");
  }
  const scheduled = triggers.filter(
    (trigger) => trigger?.type === "scheduled",
  );
  if (scheduled.length > 0) {
    refusals.push(
      "a scheduled cron trigger is declared (staging is manual-only; production owns scheduling)",
    );
  }
  const unknownTriggers = triggers.filter(
    (trigger) =>
      trigger?.type !== "queue" && trigger?.type !== "scheduled",
  );
  if (unknownTriggers.length > 0) {
    refusals.push(
      `unknown trigger type(s) ${unknownTriggers
        .map((trigger) => JSON.stringify(trigger?.type ?? trigger))
        .join(", ")}; only the single staging queue consumer is allowed`,
    );
  }
  const queueTriggers = triggers.filter(
    (trigger) => trigger?.type === "queue",
  );
  if (triggers.length !== 1 || queueTriggers.length !== 1) {
    refusals.push(
      `expected exactly one trigger: the scan queue consumer for "${expected.queue}" (found ${triggers.length})`,
    );
  }
  const expectedTrigger = expectedStagingQueueTrigger(expected);
  const queueTrigger = queueTriggers.length === 1 ? queueTriggers[0] : undefined;
  if (queueTrigger && !isDeepStrictEqual(queueTrigger, expectedTrigger)) {
    refusals.push(
      `the scan queue consumer must deep-equal the approved staging queue settings ${JSON.stringify(
        expectedTrigger,
      )}`,
    );
  }

  const env =
    worker.env &&
    typeof worker.env === "object" &&
    !Array.isArray(worker.env)
      ? worker.env
      : null;
  if (!env) {
    refusals.push(
      'env must be an object with exactly the "ASSETS" and "SCAN_QUEUE" bindings',
    );
  } else {
    const envKeys = Object.keys(env);
    const expectedEnvKeys = ["ASSETS", "SCAN_QUEUE"];
    const extraKeys = envKeys.filter((key) => !expectedEnvKeys.includes(key));
    const missingKeys = expectedEnvKeys.filter(
      (key) => !envKeys.includes(key),
    );
    if (extraKeys.length > 0) {
      refusals.push(
        `unexpected staging env binding(s) ${extraKeys.join(", ")} (env keys must be exactly ASSETS, SCAN_QUEUE)`,
      );
    }
    if (missingKeys.length > 0) {
      refusals.push(
        `missing staging env binding(s) ${missingKeys.join(", ")} (env keys must be exactly ASSETS, SCAN_QUEUE)`,
      );
    }
    if (
      "ASSETS" in env &&
      !isDeepStrictEqual(env.ASSETS, { type: "assets" })
    ) {
      refusals.push(
        'the ASSETS binding must be exactly {"type":"assets"}',
      );
    }
    if (
      "SCAN_QUEUE" in env &&
      !isDeepStrictEqual(env.SCAN_QUEUE, {
        type: "queue",
        name: expected.queue,
      })
    ) {
      refusals.push(
        `the SCAN_QUEUE binding must target only the suffixed queue "${expected.queue}"`,
      );
    }
  }

  if (refusals.length > 0) {
    throw new Error(refusals.join("; "));
  }
}

/**
 * Parse a secrets file in JSON object or .env format. Returns the values for
 * in-process validation only; callers must never print or log them.
 */
export function parseSecretsContent(content, label = "secrets file") {
  const trimmed = String(content ?? "").trim();
  if (!trimmed) throw new Error(`${label} is empty`);

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`${label} is not valid JSON`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${label} must be a JSON object of string values`);
    }
    const result = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        throw new Error(`${label} has an invalid key name "${key}"`);
      }
      if (typeof value !== "string") {
        throw new Error(`${label} value for "${key}" must be a string`);
      }
      result[key] = value;
    }
    if (Object.keys(result).length === 0) {
      throw new Error(`${label} has no keys`);
    }
    return result;
  }

  const result = {};
  const seen = new Set();
  const lines = String(content).split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith("#")) continue;
    const match =
      /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) {
      throw new Error(`${label} has an invalid line ${index + 1}`);
    }
    const [, key, rawValue] = match;
    if (seen.has(key)) {
      throw new Error(`${label} declares key "${key}" more than once`);
    }
    seen.add(key);
    let value = rawValue.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  if (Object.keys(result).length === 0) {
    throw new Error(`${label} has no keys`);
  }
  return result;
}

export function loadSecretsFile(filePath) {
  let content;
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) {
      throw new Error("not a regular file");
    }
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    const reason =
      error?.code === "ENOENT"
        ? "file does not exist"
        : error?.code === "EACCES"
          ? "permission denied"
          : (error?.message ?? String(error));
    throw new Error(
      `secrets file "${filePath}" is not readable (${reason})`,
    );
  }
  return parseSecretsContent(content, `secrets file "${filePath}"`);
}

export function assertRequiredSecretKeys(secrets) {
  const missing = [];
  for (const key of [
    "DATABASE_URL",
    "BETTER_AUTH_URL",
    "NEXT_PUBLIC_APP_URL",
  ]) {
    if (!secrets?.[key]?.trim()) missing.push(key);
  }
  if (
    !secrets?.BETTER_AUTH_SECRET?.trim() &&
    !secrets?.AUTH_SECRET?.trim()
  ) {
    missing.push("BETTER_AUTH_SECRET or AUTH_SECRET");
  }
  if (missing.length > 0) {
    throw new Error(
      `secrets file is missing required key(s): ${missing.join(", ")}`,
    );
  }
  return Object.keys(secrets).sort();
}

/**
 * Prevent shell values from silently overriding the secrets file (for example
 * an ambient production DATABASE_URL). The file is authoritative.
 */
export function assertNoSecretEnvConflicts(secrets, env = process.env) {
  const conflicts = Object.keys(secrets)
    .filter((key) => env[key] !== undefined)
    .sort();
  if (conflicts.length > 0) {
    throw new Error(
      `secret key(s) ${conflicts.join(", ")} are set in both the secrets file and process.env; ` +
        "unset them in the shell so the secrets file is authoritative",
    );
  }
}

/**
 * Staging URL vars are required and must point at the staging Worker's default
 * workers.dev host (the approved route decision). Only hosts are reported,
 * never full URL values.
 */
export function assertStagingUrlVars(source, workerName) {
  const refusals = [];
  const escapedWorker = workerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hostPattern = new RegExp(
    `^${escapedWorker}\\.[a-z0-9-]+\\.workers\\.dev$`,
    "i",
  );
  for (const name of ["BETTER_AUTH_URL", "NEXT_PUBLIC_APP_URL"]) {
    const raw = source[name]?.trim();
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
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      hostPattern.test(url.hostname);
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

/** Only two flags exist; one leading pnpm passthrough "--" is ignored. */
export function parseDeployArgs(argv) {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  const parsed = { preflightOnly: false, secretsFile: undefined };
  for (const arg of args) {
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

function describeTrigger(trigger) {
  if (!trigger || typeof trigger !== "object") return String(trigger);
  if (trigger.type === "queue") {
    return (
      `queue:${trigger.name} (batch ${trigger.maxBatchSize}, retries ${trigger.maxRetries}, ` +
      `concurrency ${trigger.maxConcurrency}, dlq ${trigger.deadLetterQueue})`
    );
  }
  if (trigger.type === "scheduled") {
    return `scheduled:${trigger.schedule}`;
  }
  return `${trigger.type ?? "unknown"}:${JSON.stringify(trigger)}`;
}

/** Resource delta printed from the evaluated staging config, never hardcoded. */
export function formatResourceDelta(worker, args = {}, secrets = undefined) {
  const triggers = Array.isArray(worker.triggers) ? worker.triggers : [];
  const queueTrigger = triggers.find((trigger) => trigger?.type === "queue");
  const queueBinding = worker.env?.SCAN_QUEUE;
  const queueName = queueTrigger?.name ?? queueBinding?.name ?? "none";
  const dlqName = queueTrigger?.deadLetterQueue ?? "none";
  const scheduled = triggers.filter(
    (trigger) => trigger?.type === "scheduled",
  );
  const exportNames =
    worker.exports && typeof worker.exports === "object"
      ? Object.keys(worker.exports)
      : [];
  const envKeys = Object.keys(worker.env ?? {});
  const observability = worker.observability
    ? JSON.stringify(worker.observability)
    : "not configured";
  const placement = worker.placement
    ? JSON.stringify(worker.placement)
    : "not configured";
  const hasCustomRoutes =
    (Array.isArray(worker.routes) && worker.routes.length > 0) ||
    (Array.isArray(worker.domains) && worker.domains.length > 0);
  const route = hasCustomRoutes
    ? JSON.stringify({
        routes: worker.routes ?? [],
        domains: worker.domains ?? [],
      })
    : `default ${worker.name}.<account>.workers.dev (no DNS change)`;

  const lines = [
    "Staging deploy — resource delta (what will be created or updated):",
    `  Worker:            ${worker.name} (entry ${worker.entrypoint ?? "(default)"})`,
    `  Scan queue:        ${queueName}`,
    `  Dead-letter queue: ${dlqName}`,
    `  Workflow:          ${exportNames.length > 0 ? exportNames.join(", ") : "none"}`,
    `  Cron trigger:      ${
      scheduled.length > 0
        ? scheduled.map((trigger) => trigger.schedule).join(", ")
        : "none (staging is manual-only)"
    }`,
    `  Declared triggers: ${
      triggers.length > 0
        ? triggers.map(describeTrigger).join("; ")
        : "none"
    }`,
    `  Bindings:          ${envKeys.length > 0 ? envKeys.join(", ") : "none"}`,
    `  Observability:     ${observability}`,
    `  Placement:         ${placement}`,
    `  Route:             ${route}`,
  ];
  if (args.secretsFile) {
    const keyList = secrets
      ? Object.keys(secrets).sort().join(", ")
      : "(not read)";
    lines.push(
      `  Secrets file:      ${args.secretsFile} (keys: ${keyList}; values are never printed)`,
    );
  }
  lines.push(
    "  cf deploy --provision (its default) creates the staging queue and DLQ on first deploy.",
  );
  lines.push("");
  return lines.join("\n");
}

export async function main(argv = process.argv.slice(2)) {
  // Unchanged policy: a generic (unsuffixed) deploy stays impossible.
  if (argv.includes("--generic-deploy")) {
    refuse(
      "generic deploy is disabled; only the staging target can deploy, and only with its own checks and approval token",
    );
    return;
  }

  try {
    const args = parseDeployArgs(argv);
    requireExplicitStagingTarget();

    // Imports the real config under tsx; the module itself fail-closes on any
    // unsuffixed staging name via assertNoSharedResources.
    const config = await import("../cloudflare.config.ts");
    const worker = config.default.worker;
    const names = config.TARGET_NAMES.staging;

    assertStagingWorkerShape(worker, names);

    const gitState = readGitState();
    if (gitState.dirty) {
      throw new Error(
        "working tree is dirty; commit or stash changes before staging preflight so the approval token matches the commit being deployed",
      );
    }
    const approvalToken = computeApprovalToken(gitState.headSha, config.default);
    console.log(`Approval token: ${approvalToken}`);
    console.log(
      `  (HEAD ${gitState.headSha} + canonical evaluated staging config; set STAGING_DEPLOY_APPROVED to this exact token)`,
    );

    if (!args.preflightOnly) {
      requireApprovalMarker(process.env, approvalToken);
    }

    let secrets;
    if (args.secretsFile) {
      secrets = loadSecretsFile(args.secretsFile);
      assertNoSecretEnvConflicts(secrets);
      assertRequiredSecretKeys(secrets);
      assertStagingUrlVars(secrets, names.worker);
    } else if (args.preflightOnly) {
      // Rehearsal without a real approval marker/secrets file is allowed, but
      // URL vars from the deploy environment are still checked.
      assertStagingUrlVars(process.env, names.worker);
    } else {
      throw new Error(
        "deploy requires --secrets-file=<path> (existing readable JSON or .env file with the staging secrets and URL vars)",
      );
    }

    console.log(formatResourceDelta(worker, args, secrets));
    if (args.preflightOnly) {
      console.log("Preflight passed (--preflight-only): nothing was built or deployed.");
      return;
    }

    runOrStop(["pnpm", "build"], "build failed; nothing was deployed");
    const cfArgs = [
      "exec",
      "cf",
      "deploy",
      "--prebuilt",
      `--secrets-file=${args.secretsFile}`,
    ];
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
