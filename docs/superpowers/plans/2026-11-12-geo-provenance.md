# Geo Run-Level Provenance (Slice 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist auditable, per-engine GEO run evidence (raw answers, citations/passages, access mode, prompt/operation linkage) so visibility metrics can be re-derived and inspected, without changing existing scan/first-scan contracts.

**Architecture:** Additive Drizzle schema + `lib/geo/provenance` domain (types, idempotency helpers, repository interface, Neon and memory adapters) mirroring `lib/scan/*`. A narrow recorder seam instruments `lib/agents/scan.ts`/collector result handling with tolerant normalization and no-op default. Expose workspace-scoped read via API route (and MCP read hook where straightforward) returning provenance IDs.

**Tech Stack:** TypeScript, vinext (Next/Workers), Drizzle ORM (`drizzle-orm/neon-http`) + Neon/Postgres, Vitest, existing workspace auth (`lib/workspace/access` / route guards), Zod where routes validate.

**Spec:** `docs/superpowers/specs/2026-11-12-geo-provenance-design.md`

## Global Constraints

- `workspace_id` on every tenant-owned row; every query filters by `workspaceId` (query isolation, not RLS).
- Never fabricate missing answers/citations/engine metadata; use nullable fields and `access_mode: "unknown"` when not known.
- Idempotent writes: retries/duplicate calls must not create duplicate observations/citations for the same `(workspaceId, operationId, promptKey, engine)`.
- Do not break existing scan contracts: `GET/POST /api/workspace/first-scan`, `lib/scan/types.ts` public shapes, and existing scan/worker tests must remain green.
- Keep changes additive and MVP-scoped: no GEO UI redesign, no new paid providers, no backfill, no auto-post side effects.
- Raw answer inline storage capped (define constant, e.g. 131072 chars); `rawAnswerBlobRef` nullable for future R2 overflow (no R2 required this slice).

## Review Focus

- **Duplicate/retried scan or collector delivery** (same operation/prompt/engine seen twice): must upsert/ignore, not duplicate rows; tests pin idempotency.
- **Engine/collector result missing answer or citations** (partial/failed/unknown shape): must persist observation with nullable/raw-best-effort fields and empty citations, never throw away the run or invent data.
- **Cross-workspace read/write** (wrong or missing workspace scope): repository and route must reject/miss data from other workspaces.
- **Oversized raw answer**: must truncate/cap inline text deterministically and set blob-ref/null without breaking record write.
- **Existing scan pipeline behavior** (no recorder / non-GEO path): scan still completes and returns same `ScanResult` shape when provenance recording is absent or no-op.

---
### Task 1: Schema — geo provenance tables

**Files:**
- Create: `drizzle/0003_geo_provenance.sql`
- Modify: `lib/db/schema.ts`
- Test: `test/geo-provenance-schema.test.ts` (or lightweight unit asserting table/column names exported if DB tests are gated; prefer pure schema-shape/unit + migration presence per repo pattern)

**Interfaces:**
- Consumes: existing `workspaces`, `scan_runs` ids (nullable FK for `scanRunId`).
- Produces: exported Drizzle tables `geoRuns`, `geoObservations`, `geoCitations` with columns/indexes below for Task 2+.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { geoRuns, geoObservations, geoCitations } from "@/lib/db/schema";

describe("geo provenance schema", () => {
  it("exports provenance tables with required columns", () => {
    expect(geoRuns.workspaceId).toBeDefined();
    expect(geoRuns.operationId).toBeDefined();
    expect(geoObservations.engine).toBeDefined();
    expect(geoObservations.accessMode).toBeDefined();
    expect(geoObservations.rawAnswer).toBeDefined();
    expect(geoCitations.observationId).toBeDefined();
    expect(geoCitations.url).toBeDefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/geo-provenance-schema.test.ts -v`  
Expected: FAIL (exports/columns missing).

- [ ] **Step 3: Add tables to `lib/db/schema.ts` and create `drizzle/0003_geo_provenance.sql`**

Define enums/types: `geo_access_mode` as `api|scraped_ui|unknown`, `geo_observation_status` as `ok|error|partial|skipped`.  
`geoRuns`: `id` uuid pk, `workspaceId` uuid fk workspaces(cascade) not null, `scanRunId` uuid fk scan_runs(cascade) nullable, `operationId` text not null, `prompt` text not null, `promptKey` text not null, `persona` text nullable, `market` text nullable, `mode` text not null default `geo`, `createdAt/updatedAt` timestamptz; unique index on (`workspaceId`,`operationId`,`promptKey`).  
`geoObservations`: `id` uuid pk, `workspaceId` uuid fk, `runId` uuid fk geoRuns(cascade) not null, `engine` text not null, `accessMode` enum not null default `unknown`, `status` enum not null, `model` text nullable, `provider` text nullable, `latencyMs` integer nullable, `costUsd` numeric(12,6) nullable, `error` text nullable, `rawAnswer` text nullable, `rawAnswerBlobRef` text nullable, `metadata` jsonb nullable, `createdAt` timestamptz; unique index on (`runId`,`engine`) (idempotent per engine attempt) and index on (`workspaceId`,`createdAt`).  
`geoCitations`: `id` uuid pk, `workspaceId` uuid fk, `observationId` uuid fk geoObservations(cascade) not null, `url` text nullable, `domain` text nullable, `title` text nullable, `snippet` text nullable, `position` integer nullable, `sourceKind` text nullable, `createdAt` timestamptz; index on (`observationId`), index on (`workspaceId`,`domain`). Keep values nullable/defensive.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run test/geo-provenance-schema.test.ts -v`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add drizzle/0003_geo_provenance.sql lib/db/schema.ts test/geo-provenance-schema.test.ts
git commit -m "feat(geo): add provenance schema for runs observations citations"
```

### Task 2: Domain types, normalizer, idempotency helpers

**Files:**
- Create: `lib/geo/provenance/types.ts`
- Create: `lib/geo/provenance/normalize.ts`
- Create: `lib/geo/provenance/index.ts`
- Test: `test/geo-provenance-normalize.test.ts`

**Interfaces:**
- Consumes: raw collector/conversation-like inputs (engine, answer text/fields, urls/citations arrays, provider metadata) — shape tolerant (`unknown`/partial).
- Produces: `GeoRunInput`, `GeoObservationRecord`, `GeoCitationRecord`, `promptKey(input)` (stable hash/string), `capRawAnswer(text, max)` returning `{ text, truncated, blobRef:null }`, `normalizeObservation(input)` returning safe observation+citations (never throws on missing fields; empty citations allowed).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { capRawAnswer, normalizeObservation, promptKey } from "@/lib/geo/provenance";

describe("geo provenance normalize", () => {
  it("builds a stable prompt key and caps oversized answers", () => {
    expect(promptKey("  Best devtool  ")).toBe(promptKey("best devtool"));
    const capped = capRawAnswer("x".repeat(10), 4);
    expect(capped.text.length).toBe(4);
    expect(capped.truncated).toBe(true);
  });

  it("tolerates missing answer/citations", () => {
    const out = normalizeObservation({ engine: "perplexity" });
    expect(out.observation.engine).toBe("perplexity");
    expect(out.observation.accessMode).toBe("unknown");
    expect(out.citations).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/geo-provenance-normalize.test.ts -v`  
Expected: FAIL.

- [ ] **Step 3: Implement types + `promptKey`, `capRawAnswer` (MAX_RAW_ANSWER_CHARS constant), `normalizeObservation`**

Deterministic prompt key (trim/lowercase/collapse whitespace or hash). `normalizeObservation` maps known fields defensively (engine string, accessMode default unknown, status default ok/error from presence of error, rawAnswer capped, citations array mapped to url/domain/title/snippet/position with nulls for missing); never invent values.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run test/geo-provenance-normalize.test.ts -v`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/geo/provenance/types.ts lib/geo/provenance/normalize.ts lib/geo/provenance/index.ts test/geo-provenance-normalize.test.ts
git commit -m "feat(geo): add provenance types and tolerant normalizer"
```

### Task 3: Repository interface + memory adapter (idempotent)

**Files:**
- Create: `lib/geo/provenance/repository.ts`
- Create: `lib/geo/provenance/memory.ts`
- Modify: `lib/geo/provenance/index.ts`
- Test: `test/geo-provenance-memory.test.ts`

**Interfaces:**
- Consumes: normalized records from Task 2.
- Produces: `GeoProvenanceStore` with `record(input: { workspaceId, operationId, scanRunId?, prompt, promptKey, persona?, market?, mode?, observations: NormalizedObservation[] }) => Promise<{ runId: string; observationIds: string[] }>`, `listRuns(workspaceId, opts?)`, `getRun(workspaceId, runId)` returning run+observations+citations or null. Memory impl is idempotent on (workspaceId, operationId, promptKey) for run and (runId, engine) for observations.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it, beforeEach } from "vitest";
import { createMemoryGeoProvenanceStore } from "@/lib/geo/provenance/memory";

describe("memory geo provenance", () => {
  it("records and replays idempotently per operation/prompt/engine", async () => {
    const store = createMemoryGeoProvenanceStore();
    const input = { workspaceId: "w1", operationId: "op1", prompt: "q", promptKey: "q", observations: [{ engine: "chatgpt", accessMode: "api" as const, status: "ok" as const, rawAnswer: "a", citations: [{ url: "https://x.test", domain: "x.test" }] }] };
    const a = await store.record(input);
    const b = await store.record(input);
    expect(a.runId).toBe(b.runId);
    const run = await store.getRun("w1", a.runId);
    expect(run?.observations).toHaveLength(1);
    expect(run?.observations[0].citations).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/geo-provenance-memory.test.ts -v`  
Expected: FAIL.

- [ ] **Step 3: Implement interface and memory store (Map-backed), enforcing workspace scoping and idempotent upsert semantics**

`getRun/listRuns` must return null/empty for other workspaces.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run test/geo-provenance-memory.test.ts -v`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/geo/provenance/repository.ts lib/geo/provenance/memory.ts lib/geo/provenance/index.ts test/geo-provenance-memory.test.ts
git commit -m "feat(geo): add provenance store interface and memory adapter"
```

### Task 4: Neon adapter

**Files:**
- Create: `lib/geo/provenance/neon.ts`
- Modify: `lib/geo/provenance/index.ts`
- Test: `test/geo-provenance-neon.test.ts` (DB-gated like other Neon tests: skip when no TEST_DATABASE_URL; assert idempotent record/get/list behavior)

**Interfaces:**
- Consumes: `getDb()` / schema tables from Task 1, types from Task 2-3.
- Produces: `createNeonGeoProvenanceStore(db?)` implementing `GeoProvenanceStore` with transactional/idempotent inserts (use `onConflictDoNothing`/`onConflictDoUpdate` on unique keys) and workspace-filtered reads.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
// db-gated: skip if !process.env.TEST_DATABASE_URL (follow repo pattern)
import { createNeonGeoProvenanceStore } from "@/lib/geo/provenance/neon";

describe.skipIf(!process.env.TEST_DATABASE_URL)("neon geo provenance", () => {
  it("records idempotently and scopes by workspace", async () => {
    const store = createNeonGeoProvenanceStore();
    // insert once, insert duplicate, assert single observation; getRun other workspace => null
    expect(store).toBeDefined();
  });
});
```

(Expand with real workspace fixture/setup consistent with existing Neon tests in this repo.)

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/geo-provenance-neon.test.ts -v`  
Expected: FAIL (module/behavior missing) or skip when no DB.

- [ ] **Step 3: Implement Neon store with idempotent upserts and workspace-filtered queries**

Use Drizzle `insert(...).onConflictDoNothing()/DoUpdate` on unique indexes from Task 1; fetch-or-create run by (workspaceId, operationId, promptKey); upsert observations by (runId, engine); replace/merge citations for observation idempotently (delete+insert in same logical operation or unique key if added) — prefer simplest correct approach and document in code.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run test/geo-provenance-neon.test.ts -v` (with TEST_DATABASE_URL)  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/geo/provenance/neon.ts lib/geo/provenance/index.ts test/geo-provenance-neon.test.ts
git commit -m "feat(geo): add neon provenance adapter"
```

### Task 5: Recorder seam and scan instrumentation

**Files:**
- Create: `lib/geo/provenance/recorder.ts`
- Modify: `lib/agents/scan.ts`
- Modify: `lib/agents/types.ts` (only if needed for optional recorder/deps typing)
- Test: `test/geo-provenance-recorder.test.ts`

**Interfaces:**
- Consumes: `ScanDeps` gains optional `geoProvenance?: GeoProvenanceStore | GeoProvenanceRecorder`; scan/collector results (conversations/ranked items, failures, cursors, source/engine metadata available in `result`/`source`).
- Produces: `GeoProvenanceRecorder`/`recordScanProvenance({ workspaceId, operationId, prompt/profile context, sourceResults })` that maps best-effort evidence into `store.record(...)` using Task 2 normalizer; no-op if recorder absent. `runScan` calls recorder once per run (or per source batch) without changing returned `ScanResult` shape/semantics.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { createMemoryGeoProvenanceStore } from "@/lib/geo/provenance/memory";
import { recordScanProvenance } from "@/lib/geo/provenance/recorder";

describe("geo provenance recorder", () => {
  it("records best-effort observations and never throws on sparse input", async () => {
    const store = createMemoryGeoProvenanceStore();
    await expect(recordScanProvenance({ store, workspaceId: "w1", operationId: "op1", prompt: "q", observations: [{ engine: "x" }] })).resolves.toBeDefined();
    const runs = await store.listRuns("w1");
    expect(runs.length).toBe(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/geo-provenance-recorder.test.ts -v`  
Expected: FAIL.

- [ ] **Step 3: Implement recorder and wire into `runScan`**

Add optional recorder/store to deps; after collecting/scoring (and on partial failures where evidence exists) call recorder with best-effort normalized observations derived from available conversation/result fields (engine/source, text/body if present, urls/citations if present). Wrap in try/catch so recording failure does not fail the scan (log-only) — but ensure idempotent store behavior is used. Keep `ScanResult` identical.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run test/geo-provenance-recorder.test.ts -v`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/geo/provenance/recorder.ts lib/agents/scan.ts lib/agents/types.ts test/geo-provenance-recorder.test.ts
git commit -m "feat(geo): record scan provenance via tolerant recorder seam"
```

### Task 6: Workspace read API route

**Files:**
- Create: `app/api/workspace/geo/provenance/route.ts`
- Create: `lib/geo/provenance/service.ts` (select memory/neon store like `lib/scan/index.ts`, or a simple factory)
- Test: `test/geo-provenance-route.test.ts`

**Interfaces:**
- Consumes: workspace auth/guard pattern used by other `app/api/workspace/*` routes; query params `runId` or list filters (`limit`, `operationId`).
- Produces: `GET` returns `{ runs: [...] }` or `{ run: {..., observations:[{..., citations:[...]}]} }` scoped to authorized workspace; 400/403/404 as appropriate. Uses `GeoProvenanceStore`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
// follow existing workspace route test harness/mocks in this repo
describe("GET /api/workspace/geo/provenance", () => {
  it("requires workspace scope and returns provenance records", async () => {
    // call route handler with authorized workspace, expect 200 + shape; unauthorized => 403
    expect(true).toBe(true);
  });
});
```

(Replace scaffold with concrete route test using repo’s existing request/mock helpers from `test/first-scan-route.test.ts` or similar workspace route tests.)

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/geo-provenance-route.test.ts -v`  
Expected: FAIL.

- [ ] **Step 3: Implement service selection and GET route with workspace authorization and scoped reads**

Return provenance IDs (`runId`, `observationId`, `citationId`) in payload. Handle missing run as 404.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run test/geo-provenance-route.test.ts -v`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/api/workspace/geo/provenance/route.ts lib/geo/provenance/service.ts test/geo-provenance-route.test.ts
git commit -m "feat(geo): add workspace provenance read API"
```

### Task 7: MCP read exposure (best-effort, consistent with existing MCP)

**Files:**
- Modify: `lib/mcp-app/*` or MCP tool registration location used by `app/api/mcp` (identify exact file during implementation)
- Test: `test/geo-provenance-mcp.test.ts` (or extend existing MCP tests)

**Interfaces:**
- Consumes: `GeoProvenanceStore`/service from Task 6.
- Produces: a read-only MCP tool (e.g. `geo_provenance_get`/`geo_provenance_list`) that takes workspace-scoped identifiers/filters and returns the same provenance payload/IDs; no side effects.

- [ ] **Step 1: Write the failing test** (against existing MCP test harness)

Assert tool is registered and returns scoped provenance for a known record / denies or omits cross-workspace data.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/geo-provenance-mcp.test.ts -v` (or targeted existing MCP test file)  
Expected: FAIL.

- [ ] **Step 3: Implement read-only tool registration wired to provenance service with workspace scoping**

If MCP registration pattern is non-trivial, keep the tool minimal (list/get by runId) and document; do not add write tools.

- [ ] **Step 4: Run test to verify it passes**

Run: targeted MCP test command  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add <mcp files> test/geo-provenance-mcp.test.ts
git commit -m "feat(geo): expose provenance records via MCP read tool"
```

### Task 8: Full verification and regression pass

**Files:**
- Modify (only if needed): tests or small fixes surfaced by full suite
- Test: existing `test/first-scan-route.test.ts`, `test/scan-*.test.ts`, `test/agent-scan.test.ts`, full suite

**Interfaces:**
- Consumes: all prior tasks.
- Produces: green `pnpm typecheck && pnpm test && pnpm build`; no regressions to scan/first-scan behavior.

- [ ] **Step 1: Run targeted regressions**

Run: `pnpm vitest run test/first-scan-route.test.ts test/agent-scan.test.ts test/scan-worker-config.test.ts test/scan-jobs.test.ts -v`  
Expected: PASS.

- [ ] **Step 2: Fix any regressions (minimal, scoped)**

If recorder integration affects expectations, adjust via no-op default/dep injection, not by weakening existing contracts.

- [ ] **Step 3: Run full checks**

Run: `pnpm typecheck && pnpm test && pnpm build`  
Expected: PASS (or document pre-existing failures unrelated to this slice, if any, with evidence).

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "chore(geo): verify provenance slice and fix regressions"
```

## Notes for executors

- Before Task 1, confirm latest migration number in `drizzle/` and name the new migration sequentially if different.
- Prefer adapting to existing test helpers/mocks (workspace auth, memory backend) rather than inventing new patterns.
- If `scan_runs` linkage from collector context is unavailable in some paths, store `operationId` and leave `scanRunId` null (still queryable and auditable).
- Do not claim completion without showing command outputs for verification steps.