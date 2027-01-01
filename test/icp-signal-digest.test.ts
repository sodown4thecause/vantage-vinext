import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import job from "../functions/icpsignaldigest";

const sql = vi.hoisted(() => vi.fn());
vi.mock("@neondatabase/serverless", () => ({ neon: () => sql }));

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";
const delivery = (name = "icp-signal-digest") => new Request("https://function.invalid/run", {
  method: "POST",
  headers: { "x-neon-trigger-invocation-id": "run-1" },
  body: JSON.stringify({ version: 1, invocation_id: "run-1", trigger: { id: "t", name, type: "schedule" },
    data: { scheduled_at: "2027-01-05T00:35:00Z" } }),
});

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", workspace);
  vi.stubEnv("DATABASE_URL", "postgres://fake.invalid/test");
  sql.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("icp signal digest", () => {
  it("counts yesterday's threads and decisions and the unreviewed backlog", async () => {
    sql.mockResolvedValueOnce([
      { platform: "reddit", source: "anyapi", threads: 5, undecided: 4 },
      { platform: "hn", source: "firecrawl_search", threads: 2, undecided: 0 },
    ]);
    sql.mockResolvedValueOnce([
      { action: "use", skipReason: null, count: 1 },
      { action: "skip", skipReason: "already-answered", count: 4 },
      { action: "skip", skipReason: "no-concrete-opening", count: 2 },
      { action: "skip", skipReason: "insufficient-evidence", count: 1 },
      { action: "skip", skipReason: "free text a person typed", count: 7 },
      { action: "not_for_me", skipReason: null, count: 2 },
    ]);
    sql.mockResolvedValueOnce([{ undecided: 31 }]);
    const report = await (await job.fetch(delivery())).json();
    expect(report).toMatchObject({
      ok: true,
      day: "2027-01-04",
      threadsSaved: 7,
      undecidedFromDay: 4,
      undecidedBacklog: 31,
      threads: [
        { platform: "reddit", source: "anyapi", count: 5 },
        { platform: "hn", source: "firecrawl_search", count: 2 },
      ],
      decisions: { use: 1, skip: 14, not_for_me: 2 },
      skipReasons: { "already-answered": 4, other: 10 },
    });
    expect(Object.keys((report as { skipReasons: object }).skipReasons)).toEqual(["already-answered", "other"]);
    expect(JSON.stringify(report)).not.toContain("free text");
    for (const [strings, ...values] of sql.mock.calls) {
      const text = (strings as string[]).join("?");
      expect(values).toContain(workspace);
      expect(text).toMatch(/workspace_id = \?/);
      expect(text).not.toMatch(/\b(insert|update|delete)\b/i);
    }
    // Every aggregate leaves fixture threads out, decisions included.
    for (const [strings] of sql.mock.calls) expect((strings as string[]).join("?")).toContain("not t.mocked");
    expect(sql.mock.calls[0]).toEqual(expect.arrayContaining(["2027-01-04T00:00:00.000Z", "2027-01-05T00:00:00.000Z"]));
  });

  it("rejects other triggers and missing configuration without querying", async () => {
    expect((await job.fetch(delivery("daily-client-zero"))).status).toBe(403);
    vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", "");
    expect((await job.fetch(delivery())).status).toBe(500);
    expect(sql).not.toHaveBeenCalled();
  });
});
