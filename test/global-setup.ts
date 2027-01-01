import fs from "node:fs";
import path from "node:path";

import { drizzle } from "drizzle-orm/neon-http";
import { migrate } from "drizzle-orm/neon-http/migrator";
import { configureLocalNeonFetch } from "./helpers/neon-local";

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
  // /defect-hunt runs tests a model wrote: no database and no migrations, however it was started.
  if (process.argv.some((arg) => /test[\\/]defects[\\/]/.test(arg))) {
    for (const name of ["TEST_DATABASE_URL", "DATABASE_URL", "POSTGRES_URL"]) process.env[name] = "";
    return;
  }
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

  configureLocalNeonFetch();

  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    console.warn(
      "[test-setup] TEST_DATABASE_URL is not set — database tests will be skipped.",
    );
    return;
  }

  // Apply pending migrations on every run. `migrate` is a no-op once the journal
  // is current, and the older check — "do the tables exist?" — silently skipped
  // every migration added after the database was first provisioned, which is how
  // a new table ends up missing in a suite that otherwise passes.
  console.info("[test-setup] applying pending migrations to the test database");
  await migrate(drizzle(url), { migrationsFolder: "./drizzle" });
}
