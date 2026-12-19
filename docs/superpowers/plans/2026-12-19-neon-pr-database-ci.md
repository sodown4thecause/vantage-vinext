# Per-PR Neon database lane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `db-tests-neon` CI job that runs `pnpm test:db` on every same-repository pull request against a throwaway Neon branch with that PR's migrations applied.

**Architecture:** One new job appended to `.github/workflows/ci.yml`, reusing its trigger, concurrency group and `contents: read` permission. The job creates a schema-only Neon branch through `neondatabase/create-branch-action@v6`, runs the existing database suite against the branch's `vantage_test` database, and deletes the branch in the same job with `if: always()`. A dependency-free test pins the trust-relevant properties of the job's YAML.

**Tech Stack:** GitHub Actions, Neon GitHub Actions (`create-branch-action@v6`, `delete-branch-action@v3`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-19-neon-pr-database-ci-design.md`

## Global Constraints

- No new dependencies.
- The job runs only when `github.event_name == 'pull_request'` and `github.event.pull_request.head.repo.fork == false`.
- The Neon key and project come from `secrets.NEON_API_KEY` and `vars.NEON_PROJECT_ID`; no literal keys anywhere in the workflow.
- `branch_type: schema-only`; branch name `ci-pr-<pull request number>-<run id>`; `expires_at` three hours after the run starts; `suspend_timeout: 300`.
- `database: vantage_test`; `TEST_DATABASE_URL` is the create step's `db_url` output and is never printed.
- Create, test and delete are three steps of one job.
- The existing `db-tests` job is not modified.

## Review Focus

- Fork pull requests have no access to the secret: the job must be skipped, not failed — Task 1.
- The create step fails before a branch exists (missing secret or variable): the delete step must not run against nothing — Task 1.
- A cancelled run cannot finish its steps: the branch must still expire — not testable here; `expires_at` and the job comment cover it.
- Many simultaneous pull requests can exceed Neon's concurrently active compute limit: the per-run delete and `suspend_timeout` release computes quickly; stated in the job comment.
- `vantage_test` missing from a schema-only child would fail the tests at connection time: visible on the first real run; no fallback by design.

---

### Task 1: Structural test for the lane

**Files:**
- Create: `test/ci-neon-database-lane.test.ts`

**Interfaces:**
- Produces: a `job(id: string): string` helper local to the test that returns one top-level job's YAML text from `.github/workflows/ci.yml`.

- [ ] **Step 1: Write the failing test**

`test/ci-neon-database-lane.test.ts`, reading `.github/workflows/ci.yml` from `process.cwd()`:

- `runs only for pull requests whose head branch is in this repository` — the job text matches `/if: github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.fork == false/`.
- `reads the Neon key and project from the integration's secret and variable` — job contains `${{ secrets.NEON_API_KEY }}` and `${{ vars.NEON_PROJECT_ID }}`; the whole file does not match `/napi_[a-z0-9]{8,}/i`.
- `copies the staging schema but none of its rows` — job contains `branch_type: schema-only`.
- `names the branch uniquely per run and expires it` — `ci-pr-${{ github.event.pull_request.number }}-${{ github.run_id }}` occurs exactly once in the job; job contains `expires_at: ${{ steps.expiry.outputs.expires_at }}`.
- `tests a database the migration test's name guard accepts` — job contains `database: vantage_test` and `TEST_DATABASE_URL: ${{ steps.neon.outputs.db_url }}`.
- `deletes the created branch even when the tests fail` — index of `if: always() && steps.neon.outputs.branch_id != ''` is after index of `run: pnpm test:db`; the text after it contains `neondatabase/delete-branch-action@v3` and `branch: ${{ steps.neon.outputs.branch_id }}`.
- `never prints the connection string` — job does not match `/echo[^\n]*db_url/`.
- `leaves the docker-based db-tests job in place` — `job("db-tests")` contains `image: pgvector/pgvector:pg18` and `${{` does not occur in it.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run test/ci-neon-database-lane.test.ts`
Expected: FAIL — `job db-tests-neon not found`.

- [ ] **Step 3: Commit**

```bash
git add test/ci-neon-database-lane.test.ts
git commit -m "test(ci): pin the trust-relevant properties of the Neon database lane"
```

### Task 2: The `db-tests-neon` job

**Files:**
- Modify: `.github/workflows/ci.yml` (append one job after `offline-eval`)
- Modify: `docs/superpowers/specs/2026-12-19-neon-pr-database-ci-design.md` (status line: approved by Liam, 19 Dec 2026)

**Interfaces:**
- Consumes: the properties Task 1's test asserts.
- Produces: CI job `db-tests-neon`; step ids `expiry` (output `expires_at`) and `neon` (the action's outputs, used by the delete step).

- [ ] **Step 1: Append the job to `.github/workflows/ci.yml`**

A comment block states why the lane exists, that the branches it creates were approved on 19 Dec 2026, that each branch has its own compute and is deleted per run so computes are released, and that the create action's outputs are secrets. Steps, in order: `actions/checkout@v4`; `pnpm/action-setup@v4`; `actions/setup-node@v4` with `node-version: 22` and `cache: pnpm`; install with `pnpm install --frozen-lockfile` and `PNPM_IGNORE_WARNING: "1"`; step `expiry` writing `expires_at=$(date -u -d '+3 hours' +%Y-%m-%dT%H:%M:%SZ)` to `$GITHUB_OUTPUT`; step `neon` using `neondatabase/create-branch-action@v6` with the Global Constraints' inputs; `run: pnpm test:db` with `TEST_DATABASE_URL: ${{ steps.neon.outputs.db_url }}`; the delete step using `neondatabase/delete-branch-action@v3`. Job fields: the Global Constraints' `if`, `runs-on: ubuntu-latest`, `timeout-minutes: 15`.

- [ ] **Step 2: Run the test to verify it passes**

Run: `pnpm exec vitest run test/ci-neon-database-lane.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 3: Verify the workflow file is still valid and nothing else broke**

Run: `python3 -c "import yaml,sys; yaml.safe_load(open('.github/workflows/ci.yml'))"` (if PyYAML is unavailable, rely on CI's own parse), then `pnpm typecheck` and `pnpm test`.
Expected: YAML parses; typecheck exit 0; unit suite green.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/ci.yml docs/superpowers/specs/2026-12-19-neon-pr-database-ci-design.md
git commit -m "ci(db): run the database suite on a throwaway Neon branch per pull request"
```

### Task 3: First real run

**Files:** none.

- [ ] **Step 1: Push the branch and open a draft PR**

The PR's own CI run is the first execution of the lane.

- [ ] **Step 2: Watch the run and the Neon project**

Expected: a `db-tests-neon` check appears and passes; the Neon project shows a `ci-pr-<n>-<run id>` branch during the run and not after it. If the create step fails on a missing secret or variable, stop and report; do not add a fallback.
