import { describe, expect, it } from "vitest";
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { migrate } from "drizzle-orm/neon-http/migrator";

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
