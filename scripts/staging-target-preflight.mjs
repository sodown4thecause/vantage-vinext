#!/usr/bin/env node

const { existsSync, readFileSync } = process.getBuiltinModule("node:fs");

const stagingConfig = "cloudflare.staging.config.ts";
const sharedResources = [
  "vantage-scan-jobs",
  "vantage-scan-jobs-dlq",
  "vantage-scan",
];

function refuse(message) {
  console.error("Refusing staging dogfood deploy: " + message);
  process.exitCode = 1;
}

if (process.argv.includes("--generic-deploy")) {
  refuse("Generic deploy is disabled. Staging requires a separately approved, distinct cloudflare.staging.config.ts.");
} else if (!existsSync(stagingConfig)) {
  refuse(stagingConfig + " does not exist. Do not deploy until the staging Worker, route, bindings, and isolated job resources are explicitly approved.");
} else {
  const source = readFileSync(stagingConfig, "utf8");
  const sharedResource = sharedResources.find((name) => source.includes(String.fromCharCode(34) + name + String.fromCharCode(34)));

  if (!source.includes('name: "vantage-vinext-staging"')) {
    refuse(stagingConfig + " must target the suffixed vantage-vinext-staging Worker.");
  } else if (sharedResource) {
    refuse(stagingConfig + " references shared resource " + sharedResource + ".");
  } else if (source.includes("triggers.scheduled")) {
    refuse(stagingConfig + " enables a scheduler; manual dogfood must remain scheduler-disabled.");
  }
}
