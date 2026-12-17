import { drizzle } from "drizzle-orm/neon-http";
import { neon } from "@neondatabase/serverless";
import * as schema from "./schema";

type VantageDb = ReturnType<typeof drizzle<typeof schema>>;

let cached: VantageDb | undefined;

function resolveDatabaseUrl(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  // Tests must never touch the production branch, even though `.env.local` is
  // loaded into the process by the vitest setup.
  const url = env.VITEST
    ? env.TEST_DATABASE_URL
    : env.DATABASE_URL ||
      env.TEST_DATABASE_URL ||
      env.POSTGRES_URL;
  const trimmed = url?.trim();
  return trimmed ? trimmed : undefined;
}

/** True when the same database env getDb() would use is configured. */
export function hasDatabaseUrl(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return resolveDatabaseUrl(env) !== undefined;
}

function getConnectionString(): string {
  const url = resolveDatabaseUrl();
  if (!url) {
    throw new Error(
      process.env.VITEST
        ? "TEST_DATABASE_URL is not configured"
        : "DATABASE_URL is not configured",
    );
  }
  return url;
}

/** Neon HTTP driver: no interactive transactions. */
export function getDb(): VantageDb {
  if (cached) return cached;
  const sql = neon(getConnectionString());
  cached = drizzle(sql, { schema });
  return cached;
}

export const db = new Proxy({} as VantageDb, {
  get(_target, prop) {
    const instance = getDb() as unknown as Record<string | symbol, unknown>;
    const value = instance[prop];
    if (typeof value === "function") {
      return (value as Function).bind(instance);
    }
    return value;
  },
});

export type Db = VantageDb;
export { schema };
