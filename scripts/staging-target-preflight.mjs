#!/usr/bin/env node

function refuse(message) {
  console.error("Refusing staging dogfood deploy: " + message);
  process.exitCode = 1;
}

if (process.argv.includes("--generic-deploy")) {
  refuse("Generic deploy is disabled. Staging requires a separately approved implementation.");
} else {
  refuse("Staging deployment is disabled until a distinct config and resource list are explicitly approved. This preflight does not validate a config or hosted runtime.");
}
