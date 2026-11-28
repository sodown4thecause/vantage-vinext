> **Archived reference: not an active plan.** See the [current product frame](../../product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

# Slice 4 — background jobs parity (cron, queues, scan workflow)

Issue #4. Branch `slice-4-background-jobs`, worktree
`/home/exedev/work/trees/data-slice4-jobs`. No Cloudflare resources are created
in this slice; the deliverable is a working mechanism plus a parity table in the
PR.

## What the platform offers (verified, not assumed)

`vinext@1.4.4` resolves the Worker entry as `./worker/index.ts` when present
(`node_modules/vinext/dist/init-cloudflare.js`, `resolveWorkerEntry`), and warns
only if that module does not import `vinext/server/fetch-handler`. So a single
Worker can serve HTTP and host event handlers.

`@cloudflare/config@0.30.2` (the `cf/config` re-export) supports, on
`defineWorker`:

- `triggers: Trigger[]` — `triggers.scheduled({ schedule })`,
  `triggers.queue({ name, maxBatchSize, maxRetries, maxConcurrency, deadLetterQueue })`
- `exports: Record<string, Export>` — `exports.workflow({ name, schedules? })`
- `env` bindings — `bindings.queue({ name })` (producer),
  `bindings.workflow({ name, worker, exportName })`

Conclusion: native Workers cron, Queues and Workflows, no fallback Worker.

## Tasks

1. **Schema** — `lib/db/schema.ts`: `scan_run_status` / `scan_run_kind` enums and
   `scan_runs` (workspace FK, kind, status, counts, cost, attempts, error,
   timestamps) with a partial unique index allowing one active run per workspace.
   Migration `drizzle/0002_scan_runs.sql` via `drizzle-kit generate`.
   Verify: migration test applies from empty; `to_regclass` finds the table.

2. **Scan service over Neon** — `lib/scan/neon-repository.ts` implements the
   existing `ScanService`; `lib/scan/index.ts` selects it when a database URL is
   configured, keeping the memory adapter behind `VANTAGE_BACKEND=memory`.
   `startFirstScan` inserts a queued run (idempotent on the active-run index) and
   dispatches. Verify: DB test signs in two users and asserts one workspace each,
   an unknown workspace gets nothing, and a second start returns the first status.

3. **Job plumbing** — `lib/jobs/scan.ts`: message schema `{ runId, workspaceId }`,
   `listDueWorkspaces` (no active run; last finished scheduled run older than the
   interval), `enqueueDueScans`, `claimScanRun` (conditional `update ... where
   status = 'queued' returning`), `finishScanRun`, `runScanJob`.
   Verify: claim twice from parallel callers yields one winner; a second enqueue
   for a workspace with an active run inserts nothing.

4. **Workflow** — `lib/jobs/scan-workflow.ts`: `ScanWorkspace extends
   WorkflowEntrypoint`, steps claim → execute → finish, reusing the same
   functions as the queue consumer. Config-only; instances are not created.

5. **Worker entry** — `worker/index.ts`: default export re-exported from
   `vinext/server/fetch-handler`, plus `scheduled`, `queue`, and
   `export { ScanWorkspace }`.

6. **Config** — `cloudflare.config.ts`: `entrypoint: "./worker/index.ts"`,
   hourly `triggers.scheduled`, `triggers.queue`, `SCAN_QUEUE` producer,
   `SCAN_WORKFLOW` binding, `exports.ScanWorkspace`.
   Verify: a test imports the config and asserts each piece is present.

7. **Docs** — `notes/handoff.md`: what is verified locally, what needs a deploy
   and resource creation (Liam), and the executor seam Slice 7 fills.

## The honest limit

Our repo has collectors but no sources table, so the scan executor cannot read
anything yet. `executeScan` is a seam that returns zero documents with reason
`no_sources_configured`; the run lifecycle, retries and idempotency are real and
tested, and the seam is the only stub. Recorded in `notes/handoff.md` and the PR.
