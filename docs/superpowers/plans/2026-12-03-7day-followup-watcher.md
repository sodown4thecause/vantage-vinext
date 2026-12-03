# Plan: Slice B — 7-Day Follow-Up Watcher (DevRelay + Discourse Solved pattern)

Spec: the Slice B task brief (7-day watch per founder reply permalink; three actionable
signals; Discourse Solved `outcomeSignal` written to the workspace ledger).
Branch: `feat/7day-followup-watcher` off `main` `dbc6f48` (worktree `~/work/worktrees/slice-b-followup-watcher`).

## Global constraints

- ZERO live model/provider/network calls, ZERO prod DB writes, ZERO Cloudflare/Neon changes.
- `drizzle/meta/_journal.json` UNTOUCHED. New SQL only in `drizzle/pending/0007_followups.sql` (pinned UNAPPLIED).
- `test/fixtures/parity/contracts.json` untouched (the new route is workspace-authenticated, not a parity pin).
- Non-memory backend refuses cleanly (route 500 `request_failed`) until Liam approves migration 0007.
- No PR, never push to main. Commit locally only.

## Design calls (mine, not in the brief)

- Thread scoping is checked, not assumed: a reply counts only if its canonical `threadPermalink`
  equals the watch's, or its `replyToPermalink` is the registered reply. `threadPermalink` at
  registration is optional and defaults to the reply permalink.
- Classification is deterministic word/phrase rules (no model). One label per reply, precedence:
  still-broken/pushback → OP fix confirmation → direct question → thanks. Reply text is untrusted:
  quoted lines (`>`) are dropped before matching and no reply text reaches the ledger.
- `upvote` is an outcome signal (summed over in-window thread replies) and never a nudge.
- Outcome ledger entry: `kind:"outcome"`, `writtenBy:"system"`, `topic` = thread host,
  `sourceUrl` = the reply permalink that carried the signal (watched reply for `upvote`),
  `evidenceRefId` = watch id, summary from fixed wording (no community text).
- Idempotency key for outcomes: (workspace, watch, outcomeSignal), stored on the watch as the
  ledger entry id. Registration is idempotent too: one watch per (workspace, canonical permalink).
- Route PATCH actions: `mark_handled` and `check` (client-supplied replies; server classifies,
  records observed outcomes, returns nudges). Unknown/foreign watch id → 404.
- `shortcut: keyword heuristics + client-supplied replies, upgrade to a collector + exemplar-trained
  classifier when Slice C lands.`

## Task 1 — `lib/followup/types.ts` + `lib/followup/watcher.ts` (pure)

Test: `test/followup-watcher.test.ts` (classification + expiry blocks).
1. Write failing tests: 7-day expiry boundary, handled → no nudges, classification table
   (`op_confirmed_fix` vs `thank_you` vs `direct_question` vs `technical_correction`), busy thread
   → zero nudges, off-thread / self / pre-window replies ignored.
2. `pnpm vitest run test/followup-watcher.test.ts` → RED (module missing / assertion).
3. Implement; re-run → GREEN. Commit.

## Task 2 — `lib/followup/store.ts` (memory, refuses on non-memory)

1. Failing tests: register canonicalizes + `expiresAt = postedAt + 7d`, dedupe per workspace +
   canonical permalink, `listActive`, idempotent `markHandled`, idempotent outcome → exactly one
   `kind:"outcome"` ledger entry per signal, defensive copies, non-memory throw.
2. RED → implement (reuses `appendLedgerEntry`, `memoryBackend`) → GREEN. Commit.

## Task 3 — pinned SQL + Drizzle table

1. Failing test: `drizzle/pending/0007_followups.sql` creates `followup_watches`, its column set
   equals `getTableColumns(followupWatches)`, journal does not mention `0007_followups`.
2. RED → add SQL (tab-indented drizzle-kit style, `--> statement-breakpoint`) and `followupWatches`
   in `lib/db/schema.ts` → GREEN. Commit.

## Task 4 — `app/api/workspace/followups/route.ts`

1. Failing tests: 401/403 (memory + neon), 404, 400 URL hygiene (`javascript:`, `data:`, credentials,
   junk), strict schemas, `cache-control: no-store`, aggregate-only logs, PATCH `check` replay
   appends no duplicate outcome.
2. RED → implement GET/POST/PATCH → GREEN. Commit.

## Task 5 — Verification + report

`pnpm typecheck`, `pnpm vitest run test/followup-watcher.test.ts test/workspace-ledger.test.ts`,
full `pnpm vitest run` (TEST_DATABASE_URL unset → DB lane skipped; record it), `pnpm build`.
Append ≤10 lines to `notes/handoff.md` (uncommitted), `hc send t1f "<HEAD + outputs>"`.
