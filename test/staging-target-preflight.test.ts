import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const stagingConfig = fileURLToPath(new URL("../cloudflare.staging.config.ts", import.meta.url));

function runPreflight(...args: string[]) {
  return spawnSync(process.execPath, ["scripts/staging-target-preflight.mjs", ...args], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
}

afterEach(() => {
  if (existsSync(stagingConfig)) unlinkSync(stagingConfig);
});

describe("staging target preflight", () => {
  it("rejects the generic deploy path", () => {
    const result = runPreflight("--generic-deploy");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Generic deploy is disabled");
  });

  it("refuses staging dogfood until a distinct config exists", () => {
    const result = runPreflight();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("cloudflare.staging.config.ts");
  });

  it("rejects an unsuffixed Worker target", () => {
    writeFileSync(stagingConfig, 'name: "vantage-vinext"');

    const result = runPreflight();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("suffixed vantage-vinext-staging Worker");
  });

  it("rejects shared job resources and an enabled scheduler", () => {
    writeFileSync(stagingConfig, 'name: "vantage-vinext-staging"\nconst queue = "vantage-scan-jobs"\ntriggers.scheduled');

    const result = runPreflight();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("shared resource vantage-scan-jobs");
  });

  it("rejects a scheduler even with isolated resource names", () => {
    writeFileSync(stagingConfig, 'name: "vantage-vinext-staging"\ntriggers.scheduled');

    const result = runPreflight();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("scheduler-disabled");
  });
});
