import { readFileSync } from "node:fs";

import { agentAuth } from "@better-auth/agent-auth";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it, vi } from "vitest";

import { vantageAgentAuth } from "@/lib/auth/agent-auth";
import { schema } from "@/lib/db/client";
import * as tables from "@/lib/db/agent-auth-schema";

type Field = {
  type: string;
  required?: boolean;
  index?: boolean;
  references?: { model: string; field: string; onDelete?: string };
};
const pluginSchema = vantageAgentAuth().schema as Record<string, { fields: Record<string, Field> }>;
const ours: Record<string, PgTable> = { ...tables };
const allTables: Record<string, PgTable> = { ...tables, user: schema.user };
const SQL_TYPES: Record<string, string> = { string: "text", date: "timestamp with time zone", number: "integer" };

const migration = readFileSync("drizzle/pending/0023_agent_auth.sql", "utf8").replace(/\r\n/g, "\n");

describe("Agent Auth tables", () => {
  it("covers every model the plugin declares, plus only our replay store", () => {
    expect(Object.keys(pluginSchema).sort()).toEqual(Object.keys(ours).sort());
    expect(Object.keys(agentAuth().schema!).sort()).toEqual(Object.keys(ours).filter((n) => n !== "agentAuthReplay").sort());
  });

  it.each(Object.keys(pluginSchema))("%s matches the plugin field for field", (model) => {
    const config = getTableConfig(ours[model]!);
    const columns = new Map(Object.entries(ours[model]!).filter(([, column]) => (column as any).columnType));
    const fields = pluginSchema[model]!.fields;
    expect([...columns.keys()].sort()).toEqual(["id", ...Object.keys(fields)].sort());

    for (const [name, field] of Object.entries(fields)) {
      const column = columns.get(name) as any;
      expect(column.getSQLType(), `${model}.${name}`).toBe(SQL_TYPES[field.type]);
      expect(column.notNull, `${model}.${name} not null`).toBe(field.required !== false);
      if (field.index) {
        expect(config.indexes.map((i) => (i.config.columns[0] as { name: string }).name)).toContain(column.name);
      }
    }

    const expected = Object.entries(fields)
      .filter(([, field]) => field.references)
      .map(([name, field]) => `${name}>${field.references!.model}.${field.references!.field}:${field.references!.onDelete}`)
      .sort();
    const actual = config.foreignKeys.map((key) => {
      const ref = key.reference();
      const name = [...columns].find(([, c]) => c === ref.columns[0])![0];
      const target = Object.entries(allTables).find(([, t]) => t === ref.foreignTable)![0];
      return `${name}>${target}.${ref.foreignColumns[0]!.name}:${key.onDelete}`;
    });
    expect(actual.sort()).toEqual(expected);
  });

  it.each(Object.keys(pluginSchema))("migration 0023 matches the %s table column for column", (model) => {
    const config = getTableConfig(ours[model]!);
    const body = new RegExp(`CREATE TABLE "${config.name}" \\(\\n([\\s\\S]*?)\\n\\);`).exec(migration)?.[1];
    expect(body, config.name).toBeDefined();
    const expected = config.columns.map(
      (c) =>
        `"${c.name}" ${c.getSQLType()}` +
        (c.primary ? " PRIMARY KEY" : "") +
        (c.hasDefault ? ` DEFAULT '${c.default}'` : "") +
        (c.notNull ? " NOT NULL" : ""),
    );
    expect(body!.split("\n").map((line) => line.trim().replace(/,$/, ""))).toEqual(expected);

    for (const index of config.indexes) {
      const column = (index.config.columns[0] as { name: string }).name;
      const where = index.config.where ? ` WHERE "${config.name}"."${column}" is not null` : "";
      expect(migration).toContain(`CREATE ${index.config.unique ? "UNIQUE " : ""}INDEX "${index.config.name}" ON "${config.name}" USING btree ("${column}")${where};`);
    }
    for (const key of config.foreignKeys) {
      const ref = key.reference();
      expect(migration.split("\n").filter((line) => line.startsWith(`ALTER TABLE "${config.name}" `)).join("\n")).toContain(
        `FOREIGN KEY ("${ref.columns[0]!.name}") REFERENCES "public"."${getTableConfig(ref.foreignTable).name}"("id") ON DELETE cascade`,
      );
    }
  });

  it("stays out of the migration journal", () => {
    expect(readFileSync("drizzle/meta/_journal.json", "utf8")).not.toContain("agent_auth");
  });

  it("is registered with the real drizzle adapter under the plugin's model names", async () => {
    const queries: string[] = [];
    const db = drizzle(async (query) => {
      queries.push(query);
      return { rows: [] };
    });
    const auth = betterAuth({
      baseURL: "http://localhost:3000",
      secret: "test-secret-that-is-long-enough-000000",
      database: drizzleAdapter(db as never, { provider: "pg", schema: { ...tables, user: schema.user } }),
      plugins: [vantageAgentAuth()],
    });
    const { adapter } = await auth.$context;
    for (const [model, table] of Object.entries(ours)) {
      queries.length = 0;
      await adapter.findOne({ model, where: [{ field: "id", value: "x" }] });
      expect(queries.join()).toContain(`from "${getTableConfig(table).name}"`);
    }
  });

  it("is wired into the app's auth instance", async () => {
    vi.resetModules();
    const registered: string[][] = [];
    vi.doMock("@/lib/db/client", () => ({ hasDatabaseUrl: () => true, getDb: () => ({}), schema }));
    vi.doMock("better-auth/adapters/drizzle", async () => {
      const { memoryAdapter } = await import("better-auth/adapters/memory");
      return {
        drizzleAdapter: (_db: unknown, config: { schema: object }) => {
          registered.push(Object.keys(config.schema));
          return memoryAdapter({});
        },
      };
    });
    vi.stubEnv("AGENT_AUTH_ENABLED", "on");
    (await import("@/lib/auth/server")).getAuth();
    expect(registered[0]).toEqual(expect.arrayContaining(Object.keys(ours)));
    vi.unstubAllEnvs();
    vi.doUnmock("@/lib/db/client");
    vi.doUnmock("better-auth/adapters/drizzle");
  });
});
