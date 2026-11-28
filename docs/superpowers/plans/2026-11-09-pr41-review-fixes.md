> **Archived reference: not an active plan.** See the [current product frame](../../product-frame.md) and [delivery board](https://github.com/users/sodown4thecause/projects/4).

# PR #41 review fixes

**Date:** 2026-11-09
**Branch:** feat/workspace-console-frame
**Source:** independent review of PR #41 (REQUEST CHANGES)

Each task is test-first where behavior is new; verification is `pnpm test` after each
group and `pnpm typecheck && pnpm test && pnpm build` before pushing.

1. **Canonical lane map** — new `lib/workspace/lanes.ts` (`WORKSPACE_LANES`,
   `LANE_LABELS`, `SAVED_ARTIFACT_LANES`); `lib/workspace/artifacts.ts` re-exports
   so existing imports keep working. `components/workspace-frame.tsx` and
   `components/lane-placeholder.tsx` read it (finding 12).
2. **Query param hardening** — `lib/workspace/query.ts#workspaceIdParam` returns
   the first value for `string | string[] | undefined`; applied in all four
   workspace pages (finding 2). Test: `?workspaceId=a&workspaceId=b` redirects,
   invalid UUID redirects.
3. **Shared lane page** — `components/workspace-lane-page.tsx` (param parse →
   redirect → auth → frame → placeholder) and
   `components/workspace-access-denied.tsx`; route files collapse to ~10 lines
   (finding 4). GTM page uses the shared denied block.
4. **Loading skeleton = frame geometry** — `app/workspace/loading.tsx` keeps the
   `md:w-56` aside and the `px-6 py-8` main so client navigation does not shift
   layout; `role="status"` + sr-only "Loading workspace"; `motion-safe:animate-pulse`
   (findings 1, 8).
5. **Test strength** — `test/workspace-frame.test.ts`: exactly one
   `aria-current="page"`, on the active lane, with all four hrefs asserted;
   `active="seo"` moves it. New `test/workspace-lane-page.test.ts` for param and
   denied behavior (finding 3, 5). `redirect` added to the next/navigation stub
   with a `NEXT_REDIRECT` marker.
6. **ScanButton view split** — export `ScanButtonView` for the error/aria-busy
   states; test it with `renderToStaticMarkup` (finding 5).
7. **A11y polish** — `main tabIndex={-1}`; nav focus ring `slate-900` with offset;
   drop the aside landmark label; keep one labelled `<nav>` (findings 7, 8, 13).
8. **GTM page** — `Promise.allSettled` for scan status + artifacts, log the
   rejected reason, drop dead `status?.` guards via a const view (findings 6, 10).
9. **Copy** — lane placeholder drops the meta "broken link" sentence and labels
   the DO class as `Agent: …` instead of presenting it as a display name (finding 11).
10. **Not changed** — unauthorized lane pages keep returning 200 with a message,
    matching `main`; revisit if lane pages become the canonical pattern (finding 14).
