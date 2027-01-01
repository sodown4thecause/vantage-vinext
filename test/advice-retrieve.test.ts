import { type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

import { getGuidance } from "../lib/advice/retrieve";

const now = new Date("2026-12-31T12:00:00Z");
const row = (over: Record<string, unknown> = {}) => ({
  topic: "llms-txt-citations", area: "geo", status: "settled", stance: "no_effect", guidance: "Skip it.",
  reviewBy: "2027-01-20", url: "https://ahrefs.com/a", title: "A", domain: "ahrefs.com", tier: 3,
  publishedAt: "2026-10-01", quote: "a quote", ...over,
});

function db(rows: unknown[] = []) {
  const execute = vi.fn(async (_query: SQL) => ({ rows }));
  const rendered = () => new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
  return { execute, rendered };
}

describe("getGuidance", () => {
  it("returns one entry per position with its sources", async () => {
    const { execute } = db([row(), row({ url: "https://moz.com/b", domain: "moz.com", tier: 4, publishedAt: null })]);
    expect(await getGuidance({ topics: ["llms-txt-citations"] }, { execute, now })).toEqual([{
      topic: "llms-txt-citations", question: "Does publishing llms.txt increase AI citations?", area: "geo",
      status: "settled", stance: "no_effect", guidance: "Skip it.", reviewBy: "2027-01-20",
      sources: [
        { url: "https://ahrefs.com/a", title: "A", domain: "ahrefs.com", tier: 3, publishedAt: "2026-10-01", quote: "a quote" },
        { url: "https://moz.com/b", title: "A", domain: "moz.com", tier: 4, publishedAt: null, quote: "a quote" },
      ],
    }]);
  });

  it("marks a position stale for 14 days after review, then drops it", async () => {
    const at = async (reviewBy: string) => getGuidance({}, { execute: db([row({ reviewBy })]).execute, now });
    expect((await at("2026-12-31"))[0]).not.toHaveProperty("stale");
    expect((await at("2026-12-30"))[0]).toMatchObject({ stale: true });
    expect((await at("2026-12-17"))[0]).toMatchObject({ stale: true });
    expect(await at("2026-12-16")).toEqual([]);
  });

  it("asks only for live, unexpired rows and searches guidance with the question text", async () => {
    const t = db();
    await getGuidance({ query: "does llms.txt help citations?", limit: 500 }, { execute: t.execute, now });
    const { sql, params } = t.rendered();
    expect(sql).toContain("superseded_at is null");
    expect(sql).toContain("websearch_to_tsquery('english'");
    expect(sql).toContain("to_tsvector('english'");
    expect(sql).not.toMatch(/workspace/i);
    expect(params).toContain("2026-12-17");
    expect(params).toContain("does or llms.txt or help or citations");
    expect(params).toContain("Does publishing llms.txt increase AI citations?");
    expect(params).toContain(20);
  });

  it("asks for nothing when no known topic is named", async () => {
    const t = db([row()]);
    expect(await getGuidance({ topics: [] }, { execute: t.execute, now })).toEqual([]);
    expect(await getGuidance({ topics: ["made-up"] }, { execute: t.execute, now })).toEqual([]);
    expect(t.execute).not.toHaveBeenCalled();
  });

  it("returns nothing when the tables are not there yet, and nothing else is swallowed", async () => {
    const fail = (error: unknown) => getGuidance({}, { execute: async () => { throw error; }, now });
    expect(await fail(Object.assign(new Error("x"), { code: "42P01" }))).toEqual([]);
    expect(await fail(Object.assign(new Error("x"), { cause: { code: "42P01" } }))).toEqual([]);
    await expect(fail(new Error("down"))).rejects.toThrow("down");
  });
});

describe("a named topic", () => {
  it("is returned even when the words of the question do not match it", async () => {
    const t = db();
    await getGuidance({ topics: ["llms-txt-citations"], query: "zebra" }, { execute: t.execute, now });
    expect(t.rendered().sql).toContain("ts_rank");
    expect(t.rendered().sql).not.toContain("@@");
    const open = db();
    await getGuidance({ query: "zebra" }, { execute: open.execute, now });
    expect(open.rendered().sql).toContain("@@");
  });
});
