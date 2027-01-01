import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGscOpportunities, previousWindow, type GscRow } from "../lib/seo/gsc-opportunities";
import job from "../functions/gscopportunities";

const sql = vi.hoisted(() => vi.fn());
vi.mock("@neondatabase/serverless", () => ({ neon: () => sql }));

const row = (query: string, page: string, clicks: number, impressions: number, position: number): GscRow =>
  ({ query, page, clicks, impressions, position });
/** Keeps a site above the 100-click line without triggering any rule. */
const bulk = row("brand", "/", 500, 1000, 1);
const rules = (current: GscRow[], previous: GscRow[] = []) =>
  findGscOpportunities(current, previous).map((found) => `${found.rule}:${found.query}:${found.page}`);

describe("GSC rules", () => {
  it("finds striking distance only for positions 4-15 with 50 impressions", () => {
    expect(rules([
      bulk,
      row("a", "/a", 1, 50, 4), row("b", "/b", 1, 50, 15), row("c", "/c", 1, 49, 8),
      row("d", "/d", 50, 500, 3.9), row("e", "/e", 1, 500, 15.1),
    ])).toEqual(["striking_distance:a:/a", "striking_distance:b:/b"]);
  });

  it("flags low CTR against the site median for the same rounded position, from 200 impressions", () => {
    const peers = [row("p1", "/p1", 30, 300, 2), row("p2", "/p2", 30, 300, 2.4), row("p3", "/p3", 30, 300, 1.6)];
    const found = findGscOpportunities(
      [bulk, ...peers, row("weak", "/w", 2, 200, 2), row("small", "/s", 0, 199, 2)], []);
    expect(found).toEqual([expect.objectContaining({
      rule: "high_impressions_low_ctr", query: "weak", page: "/w",
      evidence: { clicks: 2, impressions: 200, position: 2, ctr: 0.01, medianCtr: 0.1, thin: false },
    })]);
    expect(found[0]!.score).toBeCloseTo(18);
  });

  it("flags a 30% click decline only when the previous window had 10 clicks", () => {
    const now = [bulk, row("down", "/d", 7, 40, 2), row("mild", "/m", 8, 40, 2), row("tiny", "/t", 0, 40, 2)];
    const before = [row("down", "/d", 10, 40, 2), row("mild", "/m", 11, 40, 2), row("tiny", "/t", 9, 40, 2),
      row("gone", "/g", 20, 40, 2)];
    expect(rules(now, before)).toEqual(["declining:gone:/g", "declining:down:/d"]);
  });

  it("gives only page-level thin rows under 100 clicks", () => {
    const found = findGscOpportunities(
      [row("x", "/a", 1, 30, 6), row("y", "/a", 2, 30, 8)],
      [row("x", "/a", 20, 30, 6)]);
    expect(found).toEqual([
      expect.objectContaining({ rule: "striking_distance", query: "", page: "/a",
        evidence: { clicks: 3, impressions: 60, position: 7, ctr: 0.05, thin: true } }),
      expect.objectContaining({ rule: "declining", query: "", page: "/a", score: 17,
        evidence: expect.objectContaining({ previousClicks: 20, thin: true }) }),
    ]);
  });

  it("takes the previous window of the same length ending right before", () => {
    expect(previousWindow("2027-01-01", "2027-01-28")).toEqual({ start: "2026-12-04", end: "2026-12-31" });
  });
});

const wsA = "dc559c97-64e4-47a1-8e65-80b4408131ca";
const wsB = "7a1f0c52-2b7e-4a5e-9a53-6d1c5f0e9b21";
const site = "https://example.com/";
const stored = (workspace: string, day_start: string, day_end: string, clicks: number, position: number) => ({
  workspace, site, day_start, day_end, query: "shared query", page: `${site}post`, clicks, impressions: 300, position,
});
type Inserted = { workspace: string; site: string; day: string; rows: { rule: string; query: string; evidence: { clicks: number } }[] };
let snapshots: ReturnType<typeof stored>[];
let inserted: Inserted[];
let brokenWorkspace: string | null;

const delivery = (name: string) => new Request("https://function.invalid/run", {
  method: "POST",
  headers: { "x-neon-trigger-invocation-id": "run-1" },
  body: JSON.stringify({ version: 1, invocation_id: "run-1", trigger: { id: "t", name, type: "schedule" },
    data: { scheduled_at: "2027-02-01T00:45:00Z" } }),
});

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.stubEnv("DATABASE_URL", "postgres://fake.invalid/test");
  vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", "");
  brokenWorkspace = null;
  inserted = [];
  snapshots = [
    stored(wsA, "2027-01-01", "2027-01-28", 150, 6), stored(wsA, "2026-12-04", "2026-12-31", 150, 6),
    stored(wsB, "2027-01-01", "2027-01-28", 110, 2), stored(wsB, "2026-12-04", "2026-12-31", 400, 2),
  ];
  sql.mockReset();
  sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    if (/select distinct/i.test(text)) {
      return [...new Map(snapshots.map((s) => [`${s.workspace}${s.site}`, { workspaceId: s.workspace, siteUrl: s.site }])).values()];
    }
    if (values.includes(brokenWorkspace)) throw new Error(`driver said ${site}`);
    if (/insert into gsc_opportunities/i.test(text)) {
      const rows = JSON.parse(values.find((v) => typeof v === "string" && v.startsWith("[")) as string);
      inserted.push({ workspace: values[0] as string, site: values[1] as string, day: values[2] as string, rows });
      return rows;
    }
    // A query that forgot its workspace or site predicate would see both customers.
    let own = snapshots;
    if (/workspace_id = \?/.test(text)) own = own.filter((s) => values.includes(s.workspace));
    if (/site_url = \?/.test(text)) own = own.filter((s) => values.includes(s.site));
    if (/limit 1\s*$/.test(text)) return [...own]
      .filter((s) => !/day_end <= \?::date - \?::int/.test(text) || Date.parse(s.day_end) <= Date.parse(values[2] as string) - Number(values[3]) * 86_400_000)
      .sort((a, b) => b.day_end.localeCompare(a.day_end) || (/day_start desc/.test(text) ? b.day_start.localeCompare(a.day_start) : a.day_start.localeCompare(b.day_start))).slice(0, 1)
      .map((s) => ({ start: s.day_start, end: s.day_end }));
    return own.filter((s) => values.includes(s.day_start) && values.includes(s.day_end))
      .map((s) => ({ ...s, end: s.day_end }));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("gsc-opportunities function", () => {
  it("keeps two workspaces with the same site and query apart and reports counts only", async () => {
    const response = await job.fetch(delivery("gsc-opportunities"));
    expect(response.status).toBe(200);
    const report = await response.json();
    expect(report).toMatchObject({ ok: true, workspaces: 2, failed: 0, sites: 2, thinSites: 0, opportunities: 2,
      byRule: { striking_distance: 1, declining: 1 } });
    expect(inserted.map((i) => [i.workspace, i.site, i.day, i.rows.map((r) => [r.rule, r.evidence.clicks])])).toEqual([
      [wsA, site, "2027-02-01", [["striking_distance", 150]]],
      [wsB, site, "2027-02-01", [["declining", 110]]],
    ]);
    const output = JSON.stringify(report) + JSON.stringify(vi.mocked(console.info).mock.calls);
    for (const secret of [wsA, wsB, "example.com", "shared query"]) expect(output).not.toContain(secret);
    for (const [strings, ...values] of sql.mock.calls) {
      const text = (strings as string[]).join("?");
      if (/select distinct/i.test(text)) continue;
      expect(values.filter((v) => v === wsA || v === wsB)).toHaveLength(1);
    }
  });

  it("uses the newest window Search Console has finished", async () => {
    snapshots = [
      stored(wsA, "2027-01-01", "2027-01-28", 150, 6), stored(wsA, "2026-12-04", "2026-12-31", 150, 6),
      // Still filling up on 1 February, and an older, longer window that ends the same day.
      stored(wsA, "2027-01-04", "2027-01-31", 1, 6), stored(wsA, "2026-10-01", "2027-01-28", 900, 6),
    ];
    await job.fetch(delivery("gsc-opportunities"));
    expect(inserted.flatMap((i) => i.rows.map((r) => [r.rule, r.evidence.clicks]))).toEqual([["striking_distance", 150]]);
  });

  it("carries on when one workspace fails and counts it", async () => {
    brokenWorkspace = wsA;
    const response = await job.fetch(delivery("gsc-opportunities"));
    expect(await response.json()).toMatchObject({ ok: true, workspaces: 2, failed: 1, opportunities: 1 });
    expect(inserted.map((i) => i.workspace)).toEqual([wsB]);
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain("driver said");
  });

  it("is not ok when every workspace fails, and rejects other triggers", async () => {
    snapshots = snapshots.filter((s) => s.workspace === wsA);
    brokenWorkspace = wsA;
    expect((await job.fetch(delivery("gsc-opportunities"))).status).toBe(500);
    sql.mockClear();
    expect((await job.fetch(delivery("competitor-watch"))).status).toBe(403);
    expect(sql).not.toHaveBeenCalled();
  });
});
