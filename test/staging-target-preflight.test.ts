import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

function runPreflight(...args: string[]) {
  return spawnSync(process.execPath, ["scripts/staging-target-preflight.mjs", ...args], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
}

describe("staging target preflight", () => {
  it("rejects the generic deploy path", () => {
    const result = runPreflight("--generic-deploy");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Generic deploy is disabled");
  });

  it("cannot validate or deploy a staging target", () => {
    const result = runPreflight();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("does not validate a config or hosted runtime");
  });
});
