import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { migrate } from "drizzle-orm/neon-http/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";

const url = process.env.TEST_DATABASE_URL;

function requireTestDatabase(): string {
  if (!url) {
    console.warn(
      "[db-migration] TEST_DATABASE_URL is not set — integration tests are SKIPPED, not passing.",
    );
    throw new Error("TEST_DATABASE_URL missing");
  }
  const parsed = new URL(url);
  if (!/test/i.test(parsed.pathname)) {
    throw new Error(
      `Refusing to run destructive migrations against ${parsed.pathname}; expected a *test* database`,
    );
  }
  return url;
}

describe("migration journal", () => {
  it("parses all approved migrations 0000..0024 in strict timestamp order with unique prefixes", () => {
    const migrations = readMigrationFiles({ migrationsFolder: "./drizzle" });
    expect(migrations).toHaveLength(25);

    for (let i = 1; i < migrations.length; i += 1) {
      expect(migrations[i]!.folderMillis).toBeGreaterThan(
        migrations[i - 1]!.folderMillis,
      );
    }
    for (const migration of migrations) {
      expect(migration.sql.length).toBeGreaterThan(0);
      expect(migration.sql.join("\n")).not.toContain("PINNED UNAPPLIED");
    }

    const journal = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8"),
    ) as { entries: { idx: number; tag: string }[] };
    expect(journal.entries.map((entry) => entry.tag)).toEqual([
      "0000_init",
      "0001_workspace_member_unique",
      "0002_scan_runs",
      "0003_evidence_retrieval_offsets",
      "0004_exemplars",
      "0005_learning",
      "0006_workspace_ledger",
      "0007_followups",
      "0008_chat",
      "0009_threads",
      "0011_thread_decisions",
      "0012_thread_decision_fields",
      "0013_learning_one_promoted",
      "0018_google_search_console_connections",
      "0010_billing",
      "0014_decision_calls",
      "0015_gate_thresholds",
      "0016_learning_pairwise",
      "0017_exemplar_embeddings",
      "0019_experiments",
      "0020_gsc_snapshots",
      "0021_expert_guidance",
      "0022_workspace_onboarding",
      "0023_agent_auth",
      "0024_provider_usage",
    ]);

    const rootDir = path.join(process.cwd(), "drizzle");
    const pendingDir = path.join(rootDir, "pending");
    const sqlFiles = [
      ...fs.readdirSync(rootDir).filter((file) => file.endsWith(".sql")),
      ...(fs.existsSync(pendingDir)
        ? fs.readdirSync(pendingDir).filter((file) => file.endsWith(".sql"))
        : []),
    ];
    const prefixes = sqlFiles.map((file) => file.match(/^(\d+)_/)?.[1] ?? file);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});

const run = url ? describe : describe.skip;

run("migrations", () => {
  it("apply from empty and create pgvector, tsvector and tenant tables", async () => {
    const connection = requireTestDatabase();
    const sql = neon(connection);

    await sql`drop schema if exists drizzle cascade`;
    await sql`drop schema if exists public cascade`;
    await sql`create schema public`;

    await migrate(drizzle(connection), { migrationsFolder: "./drizzle" });

    const extensions = await sql`
      select count(*)::int as count from pg_extension where extname = 'vector'
    `;
    expect(extensions[0]?.count).toBe(1);

    const tables = (
      await sql`select tablename from pg_tables where schemaname = 'public'`
    ).map((row: Record<string, unknown>) => row.tablename);

    expect(tables).toEqual(
      expect.arrayContaining([
        "user",
        "session",
        "workspaces",
        "workspace_members",
        "evidence",
        "evidence_chunks",
        "retrieval_logs",
        "oauth_tokens",
        "exemplars",
        "learning_skill_versions",
        "learning_eval_runs",
        "learning_eval_scores",
        "workspace_ledger",
        "followup_watches",
        "workspace_messages",
        "workspace_chat_approvals",
        "threads",
        "scan_picks",
        "thread_decisions",
        "google_search_console_connections",
        "workspace_usage",
        "decision_calls",
        "gate_thresholds",
        "learning_pairwise",
        "experiments",
        "gsc_query_snapshots",
        "advice_positions",
        "workspace_onboarding",
        "agent_host",
        "provider_usage",
      ]),
    );

    const evidenceColumns = await sql`
      select column_name, data_type, is_generated
      from information_schema.columns
      where table_name = 'evidence' and column_name = 'search_vector'
    `;
    expect(evidenceColumns[0]?.is_generated).toBe("ALWAYS");

    const chunkColumns = await sql`
      select udt_name from information_schema.columns
      where table_name = 'evidence_chunks' and column_name = 'embedding'
    `;
    expect(chunkColumns[0]?.udt_name).toBe("vector");

    const indexes = (
      await sql`select indexname from pg_indexes where schemaname = 'public'`
    ).map((row: Record<string, unknown>) => row.indexname);
    expect(indexes).toContain("evidence_chunks_embedding_hnsw");
    expect(indexes).toContain("evidence_search_vector_idx");
  }, 60_000);
});
