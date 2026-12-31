import { readFileSync } from "node:fs";
import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { createNeonAdviceStore } from "../lib/advice/store";
import * as schema from "../lib/db/advice-schema";

type Query = { text: string; values: unknown[] };

function fakeSql() {
  const log: Query[] = [];
  const batches: Query[][] = [];
  const sql = Object.assign(
    (parts: TemplateStringsArray, ...values: unknown[]) => {
      const query = { text: parts.join("?"), values };
      return Object.assign(query, {
        then(done: (rows: unknown[]) => unknown) {
          log.push(query);
          return Promise.resolve(done([]));
        },
      });
    },
    { transaction: async (queries: Query[]) => { batches.push(queries); return []; } },
  );
  return { store: createNeonAdviceStore(sql as never), log, batches };
}

describe("advice store", () => {
  it("supersedes and inserts a position in one transaction", async () => {
    const t = fakeSql();
    await t.store.publish({ topic: "t", area: "geo", status: "settled", stance: "do", guidance: "Do it.",
      claimIds: ["a", "b"], bestTier: 1, domains: 2, newestEvidence: null, reviewBy: "2027-01-30" });
    expect(t.batches).toHaveLength(1);
    const [supersede, insert] = t.batches[0]!;
    expect(supersede!.text).toMatch(/update advice_positions set superseded_at = now\(\)\s+where topic = \? and superseded_at is null/);
    expect(insert!.text).toMatch(/insert into advice_positions/);
    expect(insert!.values).toContainEqual(["a", "b"]);
    expect(t.log).toEqual([]);
  });

  it("saves a source and its claim together, keeping the claim id only when nothing changed", async () => {
    const t = fakeSql();
    await t.store.save("t",
      { url: "https://ahrefs.com/a", domain: "ahrefs.com", title: "T", tier: 3, publishedAt: null, hash: "h" },
      { stance: "do", statement: "S.", quote: "Q", sampleSize: null });
    const [source, claim] = t.batches[0]!;
    expect(source!.text).toMatch(/on conflict \(url\) do update/);
    expect(claim!.text).toMatch(/on conflict \(source_id, topic\) do update/);
    expect(claim!.text).toMatch(/is distinct from/);
  });

  it("only moves or retires the live row", async () => {
    const t = fakeSql();
    await t.store.extend("p", "2027-01-30");
    await t.store.expire("p");
    for (const query of t.log) expect(query.text).toMatch(/where id = \?::uuid and superseded_at is null/);
  });

  it("never mentions a workspace", async () => {
    const source = readFileSync("lib/advice/store.ts", "utf8") + readFileSync("lib/advice/retrieve.ts", "utf8");
    expect(source).not.toMatch(/workspace_id|workspaceId/);
  });
});

describe("expert guidance migration", () => {
  const sql = readFileSync("drizzle/pending/0021_expert_guidance.sql", "utf8");
  const tables = [schema.adviceSources, schema.adviceClaims, schema.advicePositions, schema.adviceTopicChecks];

  it("is pinned unapplied and only creates", () => {
    expect(sql).toContain("PINNED UNAPPLIED");
    expect(readFileSync("drizzle/meta/_journal.json", "utf8")).not.toContain("0021_expert_guidance");
    expect(sql).not.toMatch(/\b(DROP|DELETE FROM|TRUNCATE|UPDATE "|INSERT INTO)\b/);
  });

  it("matches the Drizzle tables column for column", () => {
    for (const table of tables) {
      const name = getTableName(table);
      const start = sql.indexOf(`CREATE TABLE "${name}" (`);
      expect(start, name).toBeGreaterThanOrEqual(0);
      const block = sql.slice(start, sql.indexOf("\n);", start));
      const lines = [...block.matchAll(/^\t"([a-z0-9_]+)" (.+?),?$/gm)];
      const columns = Object.values(getTableColumns(table));
      expect(lines.map((line) => line[1]).sort(), name).toEqual(columns.map((column) => column.name).sort());
      for (const column of columns) {
        const definition = lines.find((line) => line[1] === column.name)![2]!;
        expect(definition.startsWith(column.getSQLType()), `${name}.${column.name}`).toBe(true);
        expect(/NOT NULL|PRIMARY KEY/.test(definition), `${name}.${column.name}`).toBe(column.notNull);
        expect(definition.includes("DEFAULT"), `${name}.${column.name}`).toBe(column.hasDefault);
      }
    }
  });

  it("enforces one live position per topic and the keys the store relies on", () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX "advice_positions_live_topic_uidx" ON "advice_positions" USING btree \("topic"\) WHERE "superseded_at" is null/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX "advice_sources_url_uidx" ON "advice_sources" USING btree \("url"\)/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX "advice_claims_source_topic_uidx" ON "advice_claims" USING btree \("source_id","topic"\)/);
    expect(sql).toMatch(/USING gin \(to_tsvector\('english', "topic" \|\| ' ' \|\| "guidance"\)\)/);
    expect(sql).toMatch(/FOREIGN KEY \("source_id"\) REFERENCES "public"\."advice_sources"\("id"\) ON DELETE cascade/);
  });
});
