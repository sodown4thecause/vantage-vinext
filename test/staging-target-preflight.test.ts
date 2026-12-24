import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

/**
 * CLI-level guard evidence: the script is spawned exactly the way the
 * package.json scripts run it (via tsx). Refusals are process-level:
 * wrong exit code or message means the gate leaked.
 */
function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Isolate the gate from whatever the outer environment carries.
  delete env.VANTAGE_CF_TARGET;
  delete env.STAGING_DEPLOY_APPROVED;
  delete env.BETTER_AUTH_URL;
  delete env.NEXT_PUBLIC_APP_URL;
  return env;
}

function runPreflight(args: string[], env: Record<string, string> = {}) {
  return spawnSync(
    "node_modules/.bin/tsx",
    ["scripts/staging-target-preflight.mjs", ...args],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: {
        ...baseEnv(),
        ...env,
        NODE_ENV: process.env.NODE_ENV ?? "test",
      },
    },
  );
}

const stagingUrl = "https://vantage-vinext-staging.test-account.workers.dev";
const approvedEnv: Record<string, string> = {
  VANTAGE_CF_TARGET: "staging",
  STAGING_DEPLOY_APPROVED: "1",
  BETTER_AUTH_URL: stagingUrl,
  NEXT_PUBLIC_APP_URL: stagingUrl,
};

describe("staging target preflight (CLI)", () => {
  it("rejects the generic deploy path", () => {
    const result = runPreflight(["--generic-deploy"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("generic deploy is disabled");
  });

  it("refuses without an explicit staging target", () => {
    const result = runPreflight([]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('VANTAGE_CF_TARGET must be set explicitly');
  });

  it("refuses without the out-of-repo approval marker", () => {
    const result = runPreflight([], { VANTAGE_CF_TARGET: "staging" });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("STAGING_DEPLOY_APPROVED");
  });

  it("refuses URL vars that do not point at the staging Worker", () => {
    const result = runPreflight(["--preflight-only"], {
      ...approvedEnv,
      NEXT_PUBLIC_APP_URL: "https://vantage-vinext.contextfor.dev",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must point at the staging Worker");
  });

  it("passes the approved shape with --preflight-only and never builds or deploys", () => {
    const result = runPreflight(["--preflight-only"], approvedEnv);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("resource delta");
    expect(result.stdout).toContain("vantage-vinext-staging");
    expect(result.stdout).toContain("nothing was built or deployed");
  });

  it("refuses unknown arguments", () => {
    const result = runPreflight(["--bogus"], approvedEnv);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown argument");
  });
});

describe("spawning pnpm", () => {
  async function load() {
    // @ts-expect-error -- plain .mjs script without type declarations
    return import("../scripts/staging-target-preflight.mjs");
  }

  it("runs the command directly outside Windows", async () => {
    const { spawnPlan } = await load();

    expect(spawnPlan(["pnpm", "build"], "linux")).toEqual({
      file: "pnpm",
      args: ["build"],
      shell: false,
    });
  });

  it("goes through a shell on Windows, where pnpm is pnpm.cmd", async () => {
    const { spawnPlan } = await load();

    expect(
      spawnPlan(
        ["pnpm", "exec", "cf", "deploy", "--secrets-file=C:\\My Files\\staging.env"],
        "win32",
      ),
    ).toEqual({
      file: 'pnpm exec cf deploy "--secrets-file=C:\\My Files\\staging.env"',
      args: [],
      shell: true,
    });
  });

  it("refuses characters that cmd.exe would expand inside quotes", async () => {
    const { spawnPlan } = await load();

    expect(() => spawnPlan(["pnpm", "%PATH%"], "win32")).toThrow(/cannot pass/);
  });
});
