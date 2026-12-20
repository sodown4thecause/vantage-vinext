import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The Neon database lane creates real resources in the staging Neon project on
 * every pull request, so the properties that keep that safe are pinned here:
 * who it runs for, where its credentials come from, that it copies no rows,
 * and that it always cleans up. Structural by design: no network, no secrets.
 */

const workflow = fs.readFileSync(
  path.join(process.cwd(), ".github", "workflows", "ci.yml"),
  "utf8",
);

/** Text of one top-level job of a GitHub workflow file, found by job id. */
function job(id: string): string {
  const start = workflow.indexOf(`\n  ${id}:\n`);
  expect(start, `job "${id}" not found in ci.yml`).toBeGreaterThanOrEqual(0);
  const rest = workflow.slice(start + 1);
  const nextJob = rest.slice(1).search(/\n  [a-z0-9_-]+:\s*\n/);
  return nextJob === -1 ? rest : rest.slice(0, nextJob + 1);
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

const BRANCH_NAME =
  "ci-pr-${{ github.event.pull_request.number }}-${{ github.run_id }}";

describe("db-tests-neon CI lane", () => {
  const lane = job("db-tests-neon");

  it("runs only for pull requests whose head branch is in this repository", () => {
    expect(lane).toMatch(
      /if: github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.fork == false/,
    );
  });

  it("reads the Neon key and project from the integration's secret and variable", () => {
    expect(lane).toContain("${{ secrets.NEON_API_KEY }}");
    expect(lane).toContain("${{ vars.NEON_PROJECT_ID }}");
    // A real key in the file would grant control of the whole Neon account.
    expect(workflow).not.toMatch(/napi_[a-z0-9]{8,}/i);
  });

  it("copies the staging schema but none of its rows", () => {
    expect(lane).toContain("branch_type: schema-only");
  });

  it("names the branch uniquely per run and expires it", () => {
    expect(occurrences(lane, BRANCH_NAME)).toBe(1);
    expect(lane).toContain(
      "expires_at: ${{ steps.expiry.outputs.expires_at }}",
    );
    // The expiry is the backstop for a run cancelled before its delete step,
    // and the suspend timeout stops an idle compute still being billed.
    expect(lane).toContain("date -u -d '+3 hours' +%Y-%m-%dT%H:%M:%SZ");
    expect(lane).toContain("suspend_timeout: 300");
  });

  it("tests a database the migration test's name guard accepts", () => {
    expect(lane).toContain("database: vantage_test");
    expect(lane).toContain(
      "TEST_DATABASE_URL: ${{ steps.neon.outputs.db_url }}",
    );
  });

  it("empties the throwaway database before the suite migrates it", () => {
    // A schema-only branch copies the parent's tables but not its migration
    // history, so the suite's startup migration would otherwise try to
    // recreate tables that are already there.
    const create = lane.indexOf("id: neon");
    const empty = lane.indexOf("name: Empty the throwaway database");
    const tests = lane.indexOf("run: pnpm test:db");
    expect(create).toBeGreaterThan(-1);
    expect(empty).toBeGreaterThan(create);
    expect(tests).toBeGreaterThan(empty);
    const step = lane.slice(empty, tests);
    expect(step).toContain(
      "TEST_DATABASE_URL: ${{ steps.neon.outputs.db_url }}",
    );
    expect(step).toContain("drop schema if exists drizzle cascade");
    expect(step).toContain("drop schema if exists public cascade");
    expect(step).toContain("create schema public");
  });

  it("deletes the created branch even when the tests fail", () => {
    const tests = lane.indexOf("run: pnpm test:db");
    const cleanup = lane.indexOf(
      "if: always() && steps.neon.outputs.branch_id != ''",
    );
    expect(tests).toBeGreaterThan(-1);
    expect(cleanup).toBeGreaterThan(tests);
    expect(lane.slice(cleanup)).toContain(
      "neondatabase/delete-branch-action@v3",
    );
    expect(lane.slice(cleanup)).toContain(
      "branch: ${{ steps.neon.outputs.branch_id }}",
    );
  });

  it("never prints the connection string", () => {
    expect(lane).not.toMatch(/echo[^\n]*db_url/);
  });

  it("leaves the docker-based db-tests job in place", () => {
    const dockerLane = job("db-tests");
    expect(dockerLane).toContain("image: pgvector/pgvector:pg18");
    expect(dockerLane).not.toContain("${{");
  });
});
