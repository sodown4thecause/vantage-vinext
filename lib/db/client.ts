import { drizzle } from "drizzle-orm/neon-http";
import { neon } from "@neondatabase/serverless";
import * as schema from "./schema";

type VantageDb = ReturnType<typeof drizzle<typeof schema>>;

let cached: VantageDb | undefined;

function getConnectionString(): string {
  // Tests must never touch the production branch, even though `.env.local` is
  // loaded into the process by the vitest setup.
  const url = process.env.VITEST
    ? process.env.TEST_DATABASE_URL
    : process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL ||
      process.env.POSTGRES_URL;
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
