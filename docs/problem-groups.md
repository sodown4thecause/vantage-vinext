# Problem grouping (#150)

`lib/queue/problem-groups.ts` is a pure, workspace-scoped step over permitted
normalised conversations (`CollectedConversation`). It is additive: no
collectors, model calls, scheduled jobs, network or persistence.

## Flow

1. **Tenant + policy filter.** Rows for another workspace are counted and
   dropped without exposing their URLs or titles. Deleted, excluded and
   invalid-URL rows are omitted with a reason. HN stays research/links only and
   a platform-rule override can never loosen that.
2. **Dedupe first.** Permalinks are canonicalised with
   `canonicalizePermalink`. Same canonical thread, reposts and cross-posts
   collapse into one source cluster. Every original thread is still retained
   with its canonical link, original link, timestamp, resolution state, platform
   rule, score and dedupe reason.
3. **Group related problems.** Deterministic topic tokens and constraint tokens
   (runtime versions, error codes/HTTP statuses/root causes, environments) are
   compared. Constraints must be compatible; different versions, errors or
   environments stay apart even with the same keywords.
4. **Choose a lead.** Reuses `scoreConversation` from the five-signal scorer.
   Lead usefulness excludes momentum, so popularity never substitutes for
   usefulness; lead eligibility requires an open, fresh, draftable thread on a
   lead-eligible platform. At most one lead is returned per group, with all
   other threads in `alternatives` (duplicates included) and HN links in
   `researchLinks`.
5. **Honest outcomes.** `outcome: "lead"` when a lead qualifies, `"research"`
   when only research links exist, otherwise `"empty"` with `emptyReason`.
   Repeated user claims are recorded as `claimEvidence: "unverified_user_reports"`
   and never promoted to verified product evidence.

## Output shape

Each `ProblemGroup` carries `independentSourceCount`, `openIssues`, `reason`,
`sharedTopics`, `constraints`, `lead`, `alternatives`, `researchLinks`,
`duplicateCopiesCollapsed`, `bestUsefulness` and `claimEvidence`. `stats`
summarises permitted/omitted/duplicate/independent counts and outcomes.
`omitted` has reasons for own-workspace deleted/excluded/invalid rows; foreign
workspace rows are only counted.

## Tests

`test/problem-groups.test.ts` covers syndicated launches vs independent
complaints, same keywords with different root causes/versions/environments,
one open follow-up among solved threads, stale and undated threads,
exclusions/deletions, tenant isolation, HN/platform rules, popularity vs
usefulness, repeated claims, determinism and a synthetic baseline comparison
(duplicate rate, false merges, missed useful threads, top-five relevance vs an
ungrouped five-signal baseline).

```bash
pnpm exec vitest run test/problem-groups.test.ts test/five-signal-scorer.test.ts
```

Unverified: #146 shadow results are not present in this worktree, so the
baseline comparison uses synthetic fixtures only; no live spend, provisioning,
migrations or community actions were performed.
