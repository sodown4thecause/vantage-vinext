import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getTableColumns } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

function migration(): string {
  return fs.readFileSync(
    path.join(process.cwd(), "drizzle", "0008_chat.sql"),
    "utf8",
  );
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

describe("approved migration 0008 chat schema", () => {
  it("workspace_messages columns == the drizzle table", async () => {
    const { workspaceMessages } = await import("@/lib/db/schema");
    const columns = sqlColumns(migration(), "workspace_messages");
    expect(columns).toEqual(drizzleColumns(workspaceMessages));
    for (const name of ["workspace_id", "lane", "role", "parts", "created_at"]) {
      expect(columns).toContain(name);
    }
  });

  it("workspace_chat_approvals columns == the drizzle table", async () => {
    const { workspaceChatApprovals } = await import("@/lib/db/schema");
    const columns = sqlColumns(migration(), "workspace_chat_approvals");
    expect(columns).toEqual(drizzleColumns(workspaceChatApprovals));
    for (const name of ["estimate_usd", "status", "input", "result"]) {
      expect(columns).toContain(name);
    }
  });

  it("adds the chat workspace context columns", async () => {
    const sql = migration();
    expect(sql).toContain(
      'ALTER TABLE "workspace_context" ADD COLUMN "website" text;',
    );
    expect(sql).toContain(
      'ALTER TABLE "workspace_context" ADD COLUMN "communities" text[];',
    );
    expect(sql).toContain(
      'ALTER TABLE "workspace_context" ADD COLUMN "market" text;',
    );
    const { workspaceContext } = await import("@/lib/db/schema");
    const columns = drizzleColumns(workspaceContext);
    for (const name of ["website", "communities", "market"]) {
      expect(columns).toContain(name);
    }
  });

  it("is registered in the migration journal", () => {
    const journal = fs.readFileSync(
      path.join(process.cwd(), "drizzle", "meta", "_journal.json"),
      "utf8",
    );
    expect(journal).toContain("0008_chat");
  });

  it("indexes workspace_messages by workspace and time with a cascade FK to workspaces", () => {
    const sql = migration();
    expect(sql).toMatch(
      /CREATE INDEX "workspace_messages_workspace_created_idx" ON "workspace_messages" \("workspace_id", "created_at"\)/,
    );
    expect(sql).toMatch(
      /FOREIGN KEY \("workspace_id"\) REFERENCES "public"\."workspaces" \("id"\) ON DELETE cascade/,
    );
  });

  it("keeps numeric migration prefixes unique across drizzle/ and drizzle/pending/", () => {
    const rootDir = path.join(process.cwd(), "drizzle");
    const pendingDir = path.join(rootDir, "pending");
    const sqlIn = (dir: string): string[] =>
      fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith(".sql")) : [];
    const sqlFiles = [...sqlIn(rootDir), ...sqlIn(pendingDir)];
    const prefixes = sqlFiles.map((file) => file.match(/^(\d+)_/)?.[1] ?? file);
    expect(new Set(prefixes).size, `duplicate migration prefix in: ${sqlFiles.join(", ")}`).toBe(
      prefixes.length,
    );
  });
});
