import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns, getTableName } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";

const queries: { sql: string; params: unknown[] }[] = [];
let missing = false;
vi.mock("@/lib/db/client", () => ({
  getDb: () => drizzle(async (sql: string, params: unknown[]) => {
    queries.push({ sql, params });
    if (missing) throw Object.assign(new Error('relation "x" does not exist'), { code: "42P01" });
    return { rows: [] };
  }),
  hasDatabaseUrl: () => true,
}));

import { aiAnswerChecks, workspaceOnboarding } from "@/lib/db/onboarding-schema";
import { dataAvailability, getOnboarding, neonOnboardingStore, onboardingGate } from "@/lib/onboarding/store";

const WS = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2027-01-02T10:00:00.000Z");
const none = { searchConsole: false, aiAnswerChecks: false, threads: false, decisions: false, proof: false, competitors: false };

beforeEach(() => {
  queries.length = 0;
  missing = false;
  vi.unstubAllEnvs();
});

describe("onboarding store on Postgres", () => {
  it("keeps every statement inside one workspace and claims research atomically", async () => {
    await neonOnboardingStore.get(WS);
    await neonOnboardingStore.save(WS, { step: "goal", answers: {}, completedAt: null }, true);
    expect(await neonOnboardingStore.claimResearch(WS, NOW)).toBe(false);
    await neonOnboardingStore.finishResearch(WS, NOW, "ready", null);
    expect(await neonOnboardingStore.reserveRun(WS)).toBe(false);
    for (const query of queries) expect(query.params).toContain(WS);
    const claim = queries[2]!.sql;
    expect(claim).toMatch(/^update "workspace_onboarding" set [\s\S]* where [\s\S]*"research_status" in [\s\S]*"research_started_at" < \$[\s\S]* returning/);
    expect(queries[3]!.sql).toMatch(/"research_status" = \$[\s\S]*"research_started_at" = \$/);
    expect(queries[4]!.sql).toMatch(/insert into usage_events[\s\S]*count\(\*\)/);
  });

  it("treats a missing table as not installed rather than failing", async () => {
    missing = true;
    expect(await getOnboarding(WS)).toBeNull();
    expect(await onboardingGate(WS)).toBeNull();
    expect(await dataAvailability(WS)).toEqual(none);
  });

  it("asks every availability question about this workspace only", async () => {
    await dataAvailability(WS);
    expect(queries.length).toBeGreaterThanOrEqual(6);
    for (const query of queries) {
      expect(query.sql).toContain('"workspace_id" = $');
      expect(query.params).toContain(WS);
    }
  });
});

describe("onboarding migration", () => {
  const sql = readFileSync("drizzle/pending/0022_workspace_onboarding.sql", "utf8");

  it("is pinned unapplied and matches the Drizzle tables column for column", () => {
    expect(sql).toContain("PINNED UNAPPLIED");
    expect(readFileSync("drizzle/meta/_journal.json", "utf8")).not.toContain("0022");
    for (const table of [workspaceOnboarding, aiAnswerChecks]) {
      const name = getTableName(table);
      const start = sql.indexOf(`CREATE TABLE "${name}" (`);
      expect(start, name).toBeGreaterThanOrEqual(0);
      const block = sql.slice(start, sql.indexOf("\n);", start));
      expect([...block.matchAll(/^\t"([a-z0-9_]+)" /gm)].map((m) => m[1]).sort())
        .toEqual(Object.values(getTableColumns(table)).map((column) => column.name).sort());
      expect(sql).toMatch(new RegExp(`ALTER TABLE "${name}" ADD CONSTRAINT "[a-z_]+" FOREIGN KEY`));
    }
    expect(sql).toContain('CONSTRAINT "ai_answer_checks_engine_check"');
    expect(sql).toContain('CONSTRAINT "ai_answer_checks_kind_check"');
    expect(sql).toContain('CREATE INDEX "ai_answer_checks_workspace_idx"');
    expect(sql).not.toMatch(/\b(DROP|DELETE FROM|TRUNCATE|UPDATE "|INSERT INTO)\b/);
  });
});
