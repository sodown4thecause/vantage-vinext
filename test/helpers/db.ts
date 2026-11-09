import { describe } from "vitest";

/**
 * Database-backed suites skip themselves when no test database is configured.
 *
 * Local runs load `TEST_DATABASE_URL` from `.env.test.local` (see
 * `test/global-setup.ts`), so every one of these suites runs for real. CI has no
 * secret for the database, and a suite that skipped is reported as skipped —
 * never as passing — so the gap stays visible instead of turning green by
 * absence. Point CI at a Neon branch to exercise them there too.
 */
export const databaseAvailable = Boolean(process.env.TEST_DATABASE_URL);

export const describeWithDb = databaseAvailable ? describe : describe.skip;
