# Brain Extension (Lead Magnet) Implementation Plan

> **For agentic workers:** implement task-by-task, TDD-first. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Ship an opt-in Chromium MV3 side-panel extension (`packages/brain-extension/`) that turns a founder's own URL + excerpt into one 1/1/1 evidence brief (question + attributed passage + eligible community) offline, with explicit Copy / Forget / Reset, no network on open, no autosave, and an optional post-value workspace save that fails closed.

**Architecture:** A WXT MV3 package with vanilla-TS narrow UI (side panel + popup fallback). All logic lives in pure `src/lib/*` modules with zero side effects, tested via vitest. The only manifest permission is `sidePanel`; no forbidden browser permissions or `<all_urls>` host permission.

**Tech Stack:** WXT 0.21.x, TypeScript, vitest (Node env), vanilla DOM UI (no framework).

**Spec:** GitHub issues #91 and #78; `docs/product-frame.md`; `skills/vantage/` references. Hard boundaries from the task message are the non-negotiable spec.

## Global Constraints

- Manifest permissions: ONLY `sidePanel`. NEVER `tabs`, `activeTab`, `history`, `scripting`, `clipboardRead`, or `<all_urls>` host permission.
- Zero network calls on panel open; zero autosave on mount/open; explicit Copy + Forget/Reset buttons only.
- Illustrative sample only on explicit request, labeled `Illustrative sample` even when copied.
- Optional workspace save only after value, with explicit separate consent; 401/403/network fail closed.
- Zero secrets in bundle; zero live paid provider calls; do NOT touch server auth, Cloudflare, Neon, or `test/fixtures/parity/contracts.json`.
- Do not push to main or open a PR. Commit locally on `feat/91-wxt-side-panel-lead-magnet`.

## Review Focus

1. `activeTab`/`tabs` sneaking into the manifest via WXT defaults → pinned by `manifest-permissions.test.ts` against the built manifest.
2. A host permission like `<all_urls>` or a `content_scripts` match appearing → pinned by the same audit on `host_permissions` and `content_scripts`.
3. The product name/URL leaking into copied brief text → pinned by `brief-contract.test.ts` strip test + `copy-illustrative.test.ts`.
4. `navigator.clipboard.writeText` being called without a user gesture → copy is a button handler; the copy *string* is produced by pure `copyText`, tested directly.
5. A secret (token/key) written into the bundle by WXT inlining an env var → pinned by `secrets-audit.test.ts` scanning `.output/chrome-mv3`.

---

### Task 1: Workspace wiring + manifest permission contract

**Files:**
- Modify: `pnpm-workspace.yaml` (add `packages: ["packages/*"]`)
- Create: `packages/brain-extension/package.json`
- Create: `packages/brain-extension/tsconfig.json`
- Create: `packages/brain-extension/vitest.config.ts`
- Create: `packages/brain-extension/src/lib/manifest-contract.ts`
- Test: `packages/brain-extension/test/manifest-permissions.test.ts`
- Modify: `vitest.config.ts` (extend `include` to `packages/*/test/**/*.test.ts`)
- Modify: `tsconfig.json` (add `"packages"` to `exclude`)

**Interfaces:**
- Produces: `MANIFEST_PERMISSIONS: readonly string[]` (`["sidePanel"]`), `FORBIDDEN_PERMISSIONS: readonly string[]` (`tabs`, `activeTab`, `history`, `scripting`, `clipboardRead`, `clipboardWrite`, `downloads`, `webRequest`, `webNavigation`, `bookmarks`, `cookies`, `management`, `notifications`, `privacy`, `proxy`, `topSites`, `browsingData`, `contentSettings`, `geolocation`, `identity`, `unlimitedStorage`).

- [ ] Step 1: Write failing test `manifest-permissions.test.ts` importing `MANIFEST_PERMISSIONS`/`FORBIDDEN_PERMISSIONS` and asserting `MANIFEST_PERMISSIONS` equals `["sidePanel"]` and shares nothing with `FORBIDDEN_PERMISSIONS`.
- [ ] Step 2: Run `vitest run packages/brain-extension/test/manifest-permissions.test.ts` → FAIL (module not found).
- [ ] Step 3: Add workspace + package files; implement `manifest-contract.ts`.
- [ ] Step 4: Run again → PASS.
- [ ] Step 5: `pnpm install` (links workspace, installs `wxt`), then `pnpm typecheck` root unchanged.
- [ ] Step 6: Commit.

### Task 2: brief-contract.ts (1/1/1 brief + no-fit)

**Files:**
- Create: `packages/brain-extension/src/lib/brief-contract.ts`
- Test: `packages/brain-extension/test/brief-contract.test.ts`

**Interfaces:** (final, shared)
- `buildBrief(input: BriefInput): BriefResult` where `BriefResult = Brief | NoFit`.
- `buildIllustrativeSample(): Brief` (illustrative: true).
- `stripProductMention(text, productName?, productUrl?): string`.
- `isSupportedEvidence(evidence: EvidenceInput): boolean`.
- `pickCommunity(communities): CommunityRule | undefined`.

- [ ] Step 1: Write failing tests for: 1/1/1 happy path (audience + evidence + eligible community), no-fit on missing audience, no-fit on unsupported evidence, no-fit when no eligible community, product-name removal, `pickCommunity` rule check.
- [ ] Step 2: Run → FAIL (no module).
- [ ] Step 3: Implement module with catalog (`COMMUNITIES`) where eligibility = `rulesKnown && allowsAiText`.
- [ ] Step 4: Run → PASS.
- [ ] Step 5: Commit.

### Task 3: feedback-capture.ts (SkipReason + edit-diff + shadow gate)

**Files:**
- Create: `packages/brain-extension/src/lib/feedback-capture.ts`
- Test: `packages/brain-extension/test/feedback-capture.test.ts`

**Interfaces:**
- `enum SkipReason` (4 values, closed).
- `isSkipReason(v): v is SkipReason`, `parseSkipReason(v): SkipReason | undefined`.
- `captureEditDiff(before, after, why?): EditDiff`.
- `isUnexplainedDiscard(diff): boolean`.
- `shadowGateCheck(brief: Brief): ShadowGateResult` (pure, no DOM).

- [ ] Step 1: Write failing tests (closed 4-value enum; edit-diff unexplained discard unlabeled; shadow gate pure/passes on valid brief).
- [ ] Step 2: Run → FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run → PASS.
- [ ] Step 5: Commit.

### Task 4: storage.ts + workspace-client.ts

**Files:**
- Create: `packages/brain-extension/src/lib/storage.ts`
- Create: `packages/brain-extension/src/lib/workspace-client.ts`
- Test: `packages/brain-extension/test/storage.test.ts`
- Test: `packages/brain-extension/test/workspace-client.test.ts`

**Interfaces:**
- `loadState(storage: StorageLike): LocalState | null`, `saveState`, `forget`, `reset`.
- `class WorkspaceClient` with `saveWorkspace(req): Promise<WorkspaceSaveResult>`; constructor does zero fetch; `no-consent` short-circuits; 401→`unauthorized`, 403→`forbidden`, reject→`network-error`.

- [ ] Step 1: Write failing tests (zero autosave on load; forget/reset clears; constructor zero calls; consent gate; 401/403/network fail closed).
- [ ] Step 2: Run → FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run → PASS.
- [ ] Step 5: Commit.

### Task 5: copy text + illustrative label

**Files:**
- Create: `packages/brain-extension/src/lib/copy.ts`
- Test: `packages/brain-extension/test/copy-illustrative.test.ts`

**Interfaces:** `copyText(brief: Brief): string` (always includes `Illustrative sample` label when `brief.illustrative`).

- [ ] Step 1: Write failing test (label preserved on copy).
- [ ] Step 2: Run → FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run → PASS.
- [ ] Step 5: Commit.

### Task 6: WXT MV3 scaffold + UI + secrets audit

**Files:**
- Create: `packages/brain-extension/wxt.config.ts`
- Create: `packages/brain-extension/entrypoints/sidepanel/{index.html,main.ts,style.css}`
- Create: `packages/brain-extension/entrypoints/popup/{index.html,main.ts,style.css}`
- Create: `packages/brain-extension/src/lib/panel.ts` (shared narrow renderer)
- Test: `packages/brain-extension/test/secrets-audit.test.ts`

- [ ] Step 1: Write `secrets-audit.test.ts` (skips when no `.output/chrome-mv3`).
- [ ] Step 2: Implement `wxt.config.ts` with `manifest.permissions = MANIFEST_PERMISSIONS`, `host_permissions: []`; vanilla entrypoints wiring the pure modules; no top-level fetch.
- [ ] Step 3: `wxt build -b chrome` → succeeds, `.output/chrome-mv3/manifest.json` has only `sidePanel` permission.
- [ ] Step 4: Run manifest + secrets audit against built output → PASS.
- [ ] Step 5: `pnpm typecheck` (package + root), `pnpm build` (package).
- [ ] Step 6: Commit.

### Task 7: full verification + report

- [ ] Step 1: `df -h /` (confirm space), `pnpm install`.
- [ ] Step 2: `pnpm --filter brain-extension build` (chrome-mv3) — record output.
- [ ] Step 3: `pnpm --filter brain-extension test` — record output.
- [ ] Step 4: root `pnpm typecheck` — record output.
- [ ] Step 5: root `pnpm vitest run` — record output.
- [ ] Step 6: Print built manifest permissions; send summary via `hc send t1f`.
- [ ] Step 7: Commit any remaining changes.
