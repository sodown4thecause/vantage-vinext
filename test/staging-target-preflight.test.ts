import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const tsxBin = path.join(repositoryRoot, "node_modules/.bin/tsx");

/**
 * CLI-level guard evidence: the script is spawned exactly the way the
 * package.json scripts run it (via tsx). Refusals are process-level: wrong exit
 * code or message means the gate leaked. Passing-path CLI tests run in a
 * throwaway clean git repo so the dirty-tree guard is exercised for real
 * without depending on the developer's working tree state.
 */
function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Isolate the gate from whatever the outer environment carries.
  for (const key of [
    "VANTAGE_CF_TARGET",
    "STAGING_DEPLOY_APPROVED",
    "BETTER_AUTH_URL",
    "NEXT_PUBLIC_APP_URL",
    "DATABASE_URL",
    "BETTER_AUTH_SECRET",
    "AUTH_SECRET",
  ]) {
    delete env[key];
  }
  return env;
}

function runPreflight(
  args: string[],
  env: Record<string, string> = {},
  cwd = repositoryRoot,
) {
  return spawnSync(
    tsxBin,
    [path.join(cwd, "scripts/staging-target-preflight.mjs"), ...args],
    {
      cwd,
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
  BETTER_AUTH_URL: stagingUrl,
  NEXT_PUBLIC_APP_URL: stagingUrl,
};

const cleanupDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

function makeCleanRepo(): string {
  const dir = tempDir("staging-preflight-repo-");
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  copyFileSync(path.join(repositoryRoot, "package.json"), path.join(dir, "package.json"));
  copyFileSync(
    path.join(repositoryRoot, "cloudflare.config.ts"),
    path.join(dir, "cloudflare.config.ts"),
  );
  copyFileSync(
    path.join(repositoryRoot, "scripts/staging-target-preflight.mjs"),
    path.join(dir, "scripts/staging-target-preflight.mjs"),
  );
  symlinkSync(
    path.join(repositoryRoot, "node_modules"),
    path.join(dir, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  writeFileSync(path.join(dir, ".gitignore"), "node_modules\n");
  const git = (args: string[]) =>
    spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  for (const args of [
    ["init", "-q"],
    ["-c", "user.email=test@example.com", "-c", "user.name=Test", "add", "-A"],
    [
      "-c",
      "user.email=test@example.com",
      "-c",
      "user.name=Test",
      "commit",
      "-q",
      "-m",
      "fixture",
    ],
  ]) {
    const result = git(args);
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }
  }
  return dir;
}

function writeSecrets(content: string): string {
  const dir = tempDir("staging-secrets-");
  const file = path.join(dir, "staging-secrets.env");
  writeFileSync(file, content);
  return file;
}

function validSecrets(overrides: Record<string, string> = {}): string {
  const values = {
    DATABASE_URL: "postgres://staging-db.example/neondb",
    BETTER_AUTH_SECRET: "unique-staging-auth-secret-value",
    BETTER_AUTH_URL: stagingUrl,
    NEXT_PUBLIC_APP_URL: stagingUrl,
    ...overrides,
  };
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

function preflightToken(repo: string): string {
  const result = runPreflight(["--preflight-only"], approvedEnv, repo);
  expect(result.status, result.stderr).toBe(0);
  const match = /Approval token: ([0-9a-f]{64})/.exec(result.stdout);
  expect(match, result.stdout).not.toBeNull();
  return match![1]!;
}

describe("staging target preflight (CLI)", () => {
  it("rejects the generic deploy path", () => {
    const result = runPreflight(["--generic-deploy"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("generic deploy is disabled");
  });

  it("refuses without an explicit staging target", () => {
    const result = runPreflight([]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("VANTAGE_CF_TARGET must be set explicitly");
  });

  it("refuses unknown arguments", () => {
    const result = runPreflight(["--bogus"], approvedEnv);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown argument");
  });
});

describe("staging target preflight (clean git fixture)", () => {
  it("refuses without the out-of-repo approval marker", () => {
    const repo = makeCleanRepo();
    const result = runPreflight([], { VANTAGE_CF_TARGET: "staging" }, repo);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("STAGING_DEPLOY_APPROVED");
  });

  it("refuses URL vars that do not point at the staging Worker", () => {
    const repo = makeCleanRepo();
    const result = runPreflight(
      ["--preflight-only"],
      {
        ...approvedEnv,
        NEXT_PUBLIC_APP_URL: "https://vantage-vinext.contextfor.dev",
      },
      repo,
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must point at the staging Worker");
  });

  it("prints the deterministic approval token and passes --preflight-only without requiring it", () => {
    const repo = makeCleanRepo();
    const result = runPreflight(["--preflight-only"], approvedEnv, repo);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("resource delta");
    expect(result.stdout).toContain("vantage-vinext-staging");
    expect(result.stdout).toContain('Observability:     {"enabled":true}');
    expect(result.stdout).toContain('Placement:         {"mode":"smart"}');
    expect(result.stdout).toContain("nothing was built or deployed");
    const token = /Approval token: ([0-9a-f]{64})/.exec(result.stdout)?.[1];
    expect(token).toBeDefined();

    const repeat = runPreflight(["--", "--preflight-only"], approvedEnv, repo);
    expect(repeat.status, repeat.stderr).toBe(0);
    expect(repeat.stdout).toContain(`Approval token: ${token}`);
  });

  it("refuses on a dirty working tree", () => {
    const repo = makeCleanRepo();
    const packagePath = path.join(repo, "package.json");
    writeFileSync(packagePath, `${readFileSync(packagePath, "utf8")}\n`);

    const result = runPreflight(["--preflight-only"], approvedEnv, repo);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("working tree is dirty");
  });

  it("deploy refuses without --secrets-file or with a missing secrets file", () => {
    const repo = makeCleanRepo();
    const token = preflightToken(repo);
    const deployEnv = {
      ...approvedEnv,
      STAGING_DEPLOY_APPROVED: token,
    };

    const missingArg = runPreflight([], deployEnv, repo);
    expect(missingArg.status).toBe(1);
    expect(missingArg.stderr).toContain("requires --secrets-file");

    const missingFile = runPreflight(
      [`--secrets-file=${path.join(repo, "does-not-exist.env")}`],
      deployEnv,
      repo,
    );
    expect(missingFile.status).toBe(1);
    expect(missingFile.stderr).toContain("not readable");
  });

  it("refuses an approval token that does not match HEAD + config", () => {
    const repo = makeCleanRepo();
    preflightToken(repo);
    const result = runPreflight(
      [],
      {
        ...approvedEnv,
        STAGING_DEPLOY_APPROVED: "1",
      },
      repo,
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("does not match the approval token");
  });

  it("validates a supplied secrets file in --preflight-only and never prints values", () => {
    const repo = makeCleanRepo();
    const sentinel = "sentinel-secret-value-never-print";
    const missing = writeSecrets(
      `DATABASE_URL=postgres://db\nBETTER_AUTH_SECRET=${sentinel}\n`,
    );
    const bad = runPreflight(
      ["--preflight-only", `--secrets-file=${missing}`],
      approvedEnv,
      repo,
    );
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("missing required key");
    expect(bad.stdout).not.toContain(sentinel);
    expect(bad.stderr).not.toContain(sentinel);

    const good = writeSecrets(
      validSecrets({ BETTER_AUTH_SECRET: sentinel }),
    );
    const ok = runPreflight(
      ["--preflight-only", `--secrets-file=${good}`],
      { VANTAGE_CF_TARGET: "staging" },
      repo,
    );
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain("BETTER_AUTH_SECRET");
    expect(ok.stdout).not.toContain(sentinel);
    expect(ok.stderr).not.toContain(sentinel);
  });

  it("refuses secrets-file keys that also exist in process.env", () => {
    const repo = makeCleanRepo();
    const secrets = writeSecrets(validSecrets());
    const result = runPreflight(
      ["--preflight-only", `--secrets-file=${secrets}`],
      {
        VANTAGE_CF_TARGET: "staging",
        DATABASE_URL: "postgres://production-like-shell-value",
      },
      repo,
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("DATABASE_URL");
    expect(result.stderr).toContain("process.env");
    expect(result.stderr).not.toContain("production-like-shell-value");
  });

  it("validates URL vars from the secrets file when supplied", () => {
    const repo = makeCleanRepo();
    const secrets = writeSecrets(
      validSecrets({ NEXT_PUBLIC_APP_URL: "https://vantage-vinext.contextfor.dev" }),
    );
    const result = runPreflight(
      ["--preflight-only", `--secrets-file=${secrets}`],
      { VANTAGE_CF_TARGET: "staging" },
      repo,
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must point at the staging Worker");
  });

  it.skipIf(process.platform === "win32")(
    "deploy path runs build and cf deploy with the secrets file when gates pass",
    () => {
      const repo = makeCleanRepo();
      const token = preflightToken(repo);
      const sentinel = "deploy-secret-value-never-print";
      const secrets = writeSecrets(
        validSecrets({ BETTER_AUTH_SECRET: sentinel }),
      );
      const fakeBin = tempDir("fake-pnpm-");
      const calls = path.join(fakeBin, "calls.log");
      writeFileSync(
        path.join(fakeBin, "pnpm"),
        `#!/bin/sh\necho "$@" >> "${calls}"\nexit 0\n`,
        { mode: 0o755 },
      );

      const result = spawnSync(
        tsxBin,
        [
          path.join(repo, "scripts/staging-target-preflight.mjs"),
          "--",
          `--secrets-file=${secrets}`,
        ],
        {
          cwd: repo,
          encoding: "utf8",
          env: {
            ...baseEnv(),
            VANTAGE_CF_TARGET: "staging",
            STAGING_DEPLOY_APPROVED: token,
            PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
            NODE_ENV: process.env.NODE_ENV ?? "test",
          },
        },
      );

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("resource delta");
      expect(result.stdout).not.toContain(sentinel);
      expect(result.stderr).not.toContain(sentinel);
      const logged = spawnSync("cat", [calls], { encoding: "utf8" }).stdout;
      expect(logged).toContain("build");
      expect(logged).toContain("exec cf deploy --prebuilt");
      expect(logged).toContain(`--secrets-file=${secrets}`);
    },
  );
});

describe("spawning pnpm", () => {
  async function load() {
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
