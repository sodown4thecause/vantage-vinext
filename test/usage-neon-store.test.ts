import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import { neonUsageStore } from "@/lib/billing/neon-usage";
import { DEFAULT_LIMITS } from "@/lib/billing/plans";
import { getDb } from "@/lib/db/client";
import { workspaces } from "@/lib/db/schema";
import { describeWithDb } from "./helpers/db";

/** Migration 0010 is not applied yet, so this file adds its one table and takes it away again. */
describeWithDb("usage limits on Postgres", () => {
  const id = crypto.randomUUID();
  const now = new Date("2027-01-01T12:00:00Z");
  const limits = { ...DEFAULT_LIMITS.free, scored_leads_per_day: 5, deep_searches_per_month: 1 };

  beforeAll(async () => {
    const statements = readFileSync("drizzle/pending/0010_billing.sql", "utf8")
      .split("--> statement-breakpoint").filter((part) => /(CREATE|ALTER) TABLE "workspace_usage"/.test(part));
    expect(statements).toHaveLength(2);
    for (const statement of statements) await getDb().execute(sql.raw(statement));
    await getDb().insert(workspaces).values({ id, name: "Usage test", slug: `usage-${id}` });
  });
  afterAll(async () => {
    await getDb().execute(sql`drop table if exists workspace_usage`);
    await getDb().execute(sql`delete from workspaces where id = ${id}::uuid`);
  });

  it("saves an allowed charge and refuses one over the limit without saving any of it", async () => {
    const leads = (units: number) => ({ key: "scored_leads_per_day" as const, units });
    const deep = { key: "deep_searches_per_month" as const, units: 1 };
    expect(await neonUsageStore.consume(id, [leads(3), deep], limits, now)).toEqual({ allowed: true });
    expect(await neonUsageStore.consume(id, [leads(3)], limits, now)).toMatchObject({ allowed: false, exceeded: [{ key: "scored_leads_per_day", used: 6, limit: 5 }] });
    expect((await neonUsageStore.consume(id, [leads(1), deep], limits, now)).allowed).toBe(false);
    expect(await neonUsageStore.read(id, now)).toMatchObject({ scored_leads_per_day: 3, deep_searches_per_month: 1 });
  });
});
