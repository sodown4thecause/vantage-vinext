# Per-PR Neon database lane in CI — design

Date: 2026-12-19. Status: approved by Liam, 19 Dec 2026, with the instruction
to follow Neon's setup guide (neon.com/docs/guides/neon-github-integration);
implemented on the branch that carries this document.
Decision record: Liam connected the Neon GitHub integration (19 Dec 2026) and
chose "per-PR database in CI", with the existing docker lane kept until the
Neon lane has proven itself.

## Intent and why

Run this repo's database-backed tests on every pull request against a real
Neon Postgres that has **that PR's migrations applied**, instead of only the
docker stand-in the `db-tests` job uses today.

Why now: `main` carried a red `db-tests` lane for days because code wrote
columns whose migration was unapplied (#162 → fixed by #165), and the staging
database turned out never to have had an application migration applied at all.
A lane that applies each PR's journal on the platform staging and production
actually run on catches that class of problem on the PR.

## Goals, non-goals, anti-goals

- **Goals.** Every pull request from this repository runs `pnpm test:db`
  against a throwaway Neon branch created from the staging branch's schema.
  The branch is always deleted. No staging rows reach CI.
- **Non-goals.** Preview environments; schema-diff comments; replacing the
  docker `db-tests` job (it stays until this lane has a clean track record);
  deploying or migrating anything on merge.
- **Anti-goals.** A branch that outlives its run; copying staging data into
  CI; a connection string or key in a log; running for fork pull requests,
  where secrets are not available.

## Constraints

- `NEON_API_KEY` (repository secret) and `NEON_PROJECT_ID` (repository
  variable) are installed by the Neon GitHub integration. Their presence
  cannot be read with this agent's GitHub access; the first run shows it.
- `test/00-db-migration.test.ts` refuses any database whose path lacks
  `test`, and `test/global-setup.ts` applies the PR's journal before tests.
- Repo rule: no new Neon resources without explicit approval. Liam approved
  the branches this lane creates on 19 Dec 2026.

## Approaches considered

1. **Throwaway branch per CI run (chosen).** Create, migrate and test, delete
   with `if: always()`, plus an expiry time as a backstop. Nothing can
   outlive the run, concurrent runs cannot collide, and a missed cleanup
   still expires.
2. **Branch per pull request, deleted when the PR closes.** Needs a `closed`
   trigger and a second job. Leaks a branch whenever the close event is
   missed, and reusing one name across pushes means either a reset or a stale
   schema.
3. **One long-lived `ci` branch reset before each run.** No isolation between
   concurrent pull requests, and the reset is destructive on a shared object.

## Calls made while designing (flagged to Liam, not things Liam said)

- `branch_type: schema-only`: the branch carries the staging branch's schema
  and none of its rows. The integration's default would copy data; CI does
  not need it and should not have it once staging holds real workspaces.
- Branch name `ci-pr-<number>-<run_id>`, unique per run; `expires_at` three
  hours after the run starts; `suspend_timeout: 300` so an undeleted branch
  stops billing compute.
- `database: vantage_test`. It already exists on the staging branch, is owned
  by `neondb_owner` (the role the action connects as, verified 19 Dec 2026),
  and satisfies the repo's test-name guard. The tests drop and recreate the
  `public` schema in it, so nothing there is preserved.
- Only `pull_request` events whose head is in this repository; nothing on
  `push` to `main`.
- The lane is blocking and named `db-tests-neon`. The docker `db-tests` job is
  unchanged.
- The connection string is passed from the action's output to the test step's
  environment and is never echoed.

## Left to the builder

The exact YAML in `.github/workflows/ci.yml`; a structural test for the
trust-relevant properties (fork gating, schema-only, secret references, unique
name, always-delete); and confirming on the first real run that the secret and
variable exist and that `vantage_test` is present in a schema-only child.
