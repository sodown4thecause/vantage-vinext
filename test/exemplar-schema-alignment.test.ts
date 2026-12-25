/**
 * Migration ↔ Drizzle schema alignment (issues #89/#90).
 *
 * The exemplar memory store has persisted `skipReason` / `targetStage` since
 * the Slice-2 vocabulary work, while the 0004 migration once carried no
 * columns for them — exactly the drift class this file exists to prevent.
 * Pins, for every approved, journaled migration in drizzle/:
 *
 * 1. every `CREATE TABLE` column in the SQL exists in the matching pgTable in
 *    lib/db/schema.ts and vice versa — the two definitions cannot drift;
 * 2. every ExemplarView field the store persists (including the nested
 *    `source` provenance fields) maps to a real `exemplars` column, so
 *    nothing the store can produce is un-storable;
 * 3. the optional Slice-2 fields are nullable columns (no NOT NULL/DEFAULT).
 *
 * Static by design: no database, no env, so it runs wherever CI runs.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getTableColumns } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import {
  exemplars,
  learningEvalRuns,
  learningEvalScores,
  learningSkillVersions,
} from "@/lib/db/schema";
import type { ExemplarView } from "@/lib/exemplars/types";

function migrationSql(file: string): string {
  return fs.readFileSync(path.join(process.cwd(), "drizzle", file), "utf8");
}

/** Column names of one `CREATE TABLE "name" (...)` statement in a migration. */
function sqlColumns(sql: string, table: string): Set<string> {
  const start = sql.indexOf(`CREATE TABLE "${table}" (`);
  expect(start, `CREATE TABLE "${table}" not found`).toBeGreaterThanOrEqual(0);
  const body = sql.slice(start, sql.indexOf(");", start));
  const columns = new Set<string>();
  // drizzle-kit statements are tab-indented; constraint lines live in
  // separate ALTER TABLE statements, so every tab-quoted line is a column.
  for (const match of body.matchAll(/^\t"([a-z0-9_]+)"/gm)) {
    columns.add(match[1]!);
  }
  expect(columns.size, `no columns parsed for ${table}`).toBeGreaterThan(0);
  return columns;
}

function drizzleColumns(table: PgTable): Set<string> {
  return new Set(
    Object.values(getTableColumns(table)).map((column) => column.name),
  );
}

describe("approved migrations 0004 & 0005 match lib/db/schema.ts", () => {
  it("0004 exemplars columns + pending 0017 embedding == the drizzle exemplars table", () => {
    const columns = sqlColumns(migrationSql("0004_exemplars.sql"), "exemplars");
    // #200 adds the pending embedding column; it stays out of the approved
    // journal until Liam applies 0017_exemplar_embeddings.sql.
    const pending = path.join(process.cwd(), "drizzle", "pending", "0017_exemplar_embeddings.sql");
    if (fs.existsSync(pending)) columns.add("embedding");
    expect(columns).toEqual(drizzleColumns(exemplars));
  });

  it("0005 learning columns == the drizzle learning tables", () => {
    const sql = migrationSql("0005_learning.sql");
    expect(
      sqlColumns(sql, "learning_skill_versions"),
    ).toEqual(drizzleColumns(learningSkillVersions));
    expect(sqlColumns(sql, "learning_eval_runs")).toEqual(
      drizzleColumns(learningEvalRuns),
    );
    expect(sqlColumns(sql, "learning_eval_scores")).toEqual(
      drizzleColumns(learningEvalScores),
    );
  });
});

describe("every ExemplarView field is storable in the exemplars table", () => {
  // Exhaustive at compile time: a field added to ExemplarView without being
  // listed here fails typecheck, and a listed field without its column fails
  // the test — the store and the schema cannot drift apart silently.
  const viewFields: Record<keyof ExemplarView, true> = {
    id: true,
    source: true,
    excerpt: true,
    judgment: true,
    why: true,
    tags: true,
    consent: true,
    policyVersion: true,
    weakerExcerpt: true,
    approvedDraftDiff: true,
    skipReason: true,
    targetStage: true,
    status: true,
    split: true,
    createdAt: true,
  };

  const toColumn = (field: string) =>
    field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

  it("maps every flat view field and every nested source field to a column", () => {
    const columns = sqlColumns(migrationSql("0004_exemplars.sql"), "exemplars");
    for (const field of Object.keys(viewFields)) {
      if (field === "source") continue;
      expect(columns, `ExemplarView.${field}`).toContain(toColumn(field));
    }
    // source.permalink is the canonical form the view stores; the table also
    // keeps the as-submitted permalink plus canonical_permalink for dedup.
    for (const field of ["community", "threadId", "permalink", "postedAt"] as const) {
      expect(columns, `ExemplarView.source.${field}`).toContain(toColumn(field));
    }
  });

  it("optional Slice-2 fields are nullable columns (no NOT NULL/DEFAULT)", () => {
    const sql = migrationSql("0004_exemplars.sql");
    expect(sql).toMatch(/^\t"skip_reason" text,$/m);
    expect(sql).toMatch(/^\t"target_stage" text,$/m);
  });
});
