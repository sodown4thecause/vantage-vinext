import { readFileSync } from "node:fs";
import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "../lib/db/schema";

const read = (file: string) => readFileSync(`drizzle/pending/${file}`, "utf8");
const journal = readFileSync("drizzle/meta/_journal.json", "utf8");

const tables = {
  "0019_experiments.sql": [
    schema.experiments, schema.evalResults, schema.routineInbox,
    schema.providerBudgetDays, schema.experimentReports, schema.competitorSnapshots,
  ],
  "0020_gsc_snapshots.sql": [schema.gscQuerySnapshots, schema.gscOpportunities],
};

function createBlock(sql: string, table: string): string {
  const start = sql.indexOf(`CREATE TABLE "${table}" (`);
  expect(start, table).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf("\n);", start));
}

describe("experiment migrations", () => {
  it.each(Object.entries(tables))("%s is pinned unapplied", (file) => {
    expect(read(file)).toContain("PINNED UNAPPLIED");
    expect(journal).not.toContain(file.replace(".sql", ""));
  });

  it.each(Object.entries(tables))("%s matches the Drizzle tables column for column", (file, defined) => {
    const sql = read(file);
    for (const table of defined) {
      const name = getTableName(table);
      const inSql = [...createBlock(sql, name).matchAll(/^\t"([a-z0-9_]+)" /gm)].map((match) => match[1]);
      expect(inSql.sort(), name).toEqual(Object.values(getTableColumns(table)).map((c) => c.name).sort());
      expect(sql).toMatch(new RegExp(`ALTER TABLE "${name}" ADD CONSTRAINT "[a-z_]+" FOREIGN KEY \\("workspace_id"\\) REFERENCES "public"\\."workspaces"\\("id"\\)`));
    }
    expect(sql).not.toMatch(/\b(DROP|DELETE FROM|TRUNCATE|UPDATE "|INSERT INTO)\b/);
  });

  it("indexes the latest-window lookup and allows one identical snapshot a day", () => {
    expect(read("0020_gsc_snapshots.sql")).toContain('"gsc_query_snapshots" USING btree ("workspace_id","site_url","day_end","day_start")');
    expect(read("0019_experiments.sql")).toMatch(/UNIQUE INDEX "competitor_snapshots_day_uidx".*"workspace_id","url","content_sha256",\(\("fetched_at" at time zone 'utc'\)::date\)\)/);
  });

  it("enforces the keys the runner and ingest rely on", () => {
    const sql = read("0019_experiments.sql");
    expect(sql).toMatch(/UNIQUE\("workspace_id","slug"\)/);
    expect(sql).toMatch(/UNIQUE\("workspace_id","id"\)/);
    expect(sql).toMatch(/UNIQUE\("experiment_id","run_key"\)/);
    expect(sql).toMatch(/FOREIGN KEY \("workspace_id","experiment_id"\) REFERENCES "public"\."experiments"\("workspace_id","id"\)/);
    expect(sql).toMatch(/UNIQUE\("workspace_id","payload_sha256"\)/);
    expect(sql).toMatch(/PRIMARY KEY\("workspace_id","provider","day"\)/);
    expect(sql).toMatch(/PRIMARY KEY\("workspace_id","day"\)/);
    const gsc = read("0020_gsc_snapshots.sql");
    expect(gsc).toMatch(/PRIMARY KEY\("workspace_id","site_url","query","page","day_start","day_end"\)/);
    expect(gsc).toMatch(/UNIQUE\("workspace_id","site_url","rule","query","page","created_day"\)/);
  });
});
