import fs from "node:fs";
import path from "node:path";

import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { migrate } from "drizzle-orm/neon-http/migrator";

/**
 * Runs once per `vitest run`, before any test file.
 *
 * The database tests share one database, and `test/00-db-migration.test.ts`
 * resets it. Without this, running a single database test file on a fresh or
 * just-reset database fails with `relation does not exist` — an ordering
 * accident, not a real defect. Applying pending migrations here makes every
 * entry point (one file or the whole suite) see a valid schema.
 */
export default async function setup(): Promise<void> {
  for (const file of [".env.local", ".env.test.local"]) {
    const full = path.join(process.cwd(), file);
    if (!fs.existsSync(full)) continue;
    for (const line of fs.readFileSync(full, "utf8").split("\n")) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (!match) continue;
      const [, key, raw] = match;
      if (process.env[key] === undefined) {
        process.env[key] = raw.replace(/^['"]|['"]$/g, "");
      }
    }
  }

  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    console.warn(
      "[test-setup] TEST_DATABASE_URL is not set — database tests will be skipped.",
    );
    return;
  }

  const sql = neon(url);
  const [row] = await sql`
    select
      to_regclass('public.workspaces') as workspaces,
      to_regclass('drizzle.__drizzle_migrations') as migrations
  `;
  if (row?.workspaces && row?.migrations) return;

  console.info("[test-setup] applying migrations to the test database");
  await sql`drop schema if exists drizzle cascade`;
  await sql`drop schema if exists public cascade`;
  await sql`create schema public`;
  await migrate(drizzle(url), { migrationsFolder: "./drizzle" });
}
