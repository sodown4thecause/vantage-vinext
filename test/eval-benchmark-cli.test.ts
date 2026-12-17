import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { makeCase, makeManifest, makeTargetCases, makeOldCases } from "./helpers/eval-fixtures";
import { buildCoverageReport } from "@/lib/eval/benchmark-coverage";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "scripts/eval/benchmark-manifest.ts");
const dir = mkdtempSync(join(tmpdir(), "eval-benchmark-cli-"));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function runCli(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 15_000,
  });
}

describe("offline benchmark manifest CLI", { timeout: 30_000 }, () => {
  it("validates a synthetic manifest offline and exits 0", () => {
    const file = join(dir, "manifest.json");
    writeFileSync(file, JSON.stringify(makeManifest()));
    const result = runCli(["validate", file]);
    expect(result.status, result.stderr).toBe(0);
    const out = JSON.parse(result.stdout);
    expect(out.valid).toBe(true);
  });

  it("rejects an unapproved source with a non-zero exit and machine-readable issues", () => {
    const file = join(dir, "bad-manifest.json");
    writeFileSync(
      file,
      JSON.stringify(makeManifest({ cases: [makeCase({ source: "alexandria" })] })),
    );
    const result = runCli(["validate", file]);
    expect(result.status).not.toBe(0);
    const out = JSON.parse(result.stdout);
    expect(out.valid).toBe(false);
    expect(out.issues.map((i: { code: string }) => i.code)).toContain(
      "unapproved-source",
    );
  });

  it("prints an honest coverage report and freeze split", () => {
    const coverFile = join(dir, "coverage.json");
    writeFileSync(
      coverFile,
      JSON.stringify({
        cases: makeTargetCases(),
        oldCases: makeOldCases(36),
        exclusions: [],
        deletions: [],
      }),
    );
    const coverOut = JSON.parse(execFileSync(
      process.execPath,
      ["--import", "tsx", CLI, "coverage", coverFile],
      { cwd: ROOT, encoding: "utf8", timeout: 15_000 },
    ));
    expect(coverOut.total).toEqual(
      expect.objectContaining({ target: 200, actual: 200, shortfall: 0 }),
    );

    const freezeFile = join(dir, "freeze.json");
    writeFileSync(freezeFile, JSON.stringify({ cases: makeTargetCases() }));
    const freezeOut = JSON.parse(execFileSync(
      process.execPath,
      ["--import", "tsx", CLI, "freeze", freezeFile],
      { cwd: ROOT, encoding: "utf8", timeout: 15_000 },
    ));
    expect(freezeOut.target).toBe(80);
    expect(freezeOut.achieved).toBeGreaterThanOrEqual(80);
    expect(freezeOut.frozenIds.length).toBe(freezeOut.achieved);
  });

  it("fails clearly on a missing file", () => {
    const result = runCli(["validate", join(dir, "does-not-exist.json")]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/not found|ENOENT/i);
  });
});
