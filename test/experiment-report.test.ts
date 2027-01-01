import { describe, expect, it } from "vitest";
import {
  buildDailyReport,
  dailyReportSchema,
  renderMarkdown,
  type ReportResult,
} from "../lib/experiments/report";
import { runReport } from "../scripts/experiments/report";

const day = "2026-12-30";
const experiments = [
  { id: "1", slug: "gate-reddit", source: "neon" as const, minN: 2 },
  { id: "2", slug: "aside-problem-radar", source: "aside" as const, minN: 2 },
  { id: "3", slug: "basket", source: "neon" as const, minN: 2 },
  { id: "4", slug: "aside-blind-reply", source: "aside" as const, minN: 2 },
];
const row = (experimentId: string, runDay: string, more: Partial<ReportResult> = {}): ReportResult => ({
  experimentId,
  runDay,
  status: "done",
  verdict: "win",
  n: 2,
  criticalRegressions: 0,
  items: [`${runDay}-a`, `${runDay}-b`],
  candidate: null,
  ...more,
});
const input = {
  day,
  experiments,
  results: [
    row("1", "2026-12-28"),
    row("1", "2026-12-29"),
    row("1", day),
    row("1", day),
    row("2", day, { verdict: "loss" }),
    row("3", day, { status: "no_data", verdict: null }),
    row("3", day, { status: "skipped_budget", verdict: null }),
  ],
  budgets: [{ provider: "firecrawl" as const, used: 500, limit: 500, stopped: true }],
};

describe("daily experiment report", () => {
  it("counts the day, finds candidates and lists silent routines", () => {
    const report = buildDailyReport(input, {});
    expect(report).toMatchObject({
      day,
      targetRuns: 19,
      ran: 4,
      byStatus: { done: 3, no_data: 1, skipped_budget: 1 },
      bySource: { neon: 3, aside: 1 },
      wins: ["gate-reddit"],
      losses: ["aside-problem-radar"],
      promotionCandidates: ["gate-reddit"],
      noDataExperiments: 1,
    });
    expect(report.missingRoutines).toHaveLength(8);
    expect(report.missingRoutines).not.toContain("problem-radar");
    expect(report.spend.firecrawl).toEqual({ used: 500, limit: 500, stopped: true });
    expect(report.spend.anyapi).toEqual({ used: 0, limit: 0.6, stopped: false });
    expect(dailyReportSchema.parse(report)).toEqual(report);
  });

  it("expects the weekly routine on Fridays only", () => {
    const missing = (date: string) => buildDailyReport({ day: date, experiments, results: [], budgets: [] }, {});
    expect(missing("2027-01-08").missingRoutines).toContain("seo-geo-baseline");
    expect(missing("2027-01-08").targetRuns).toBe(20);
    expect(missing("2027-01-07").missingRoutines).not.toContain("seo-geo-baseline");
  });

  it("judges each routine candidate on its own and never a routine that only measures", () => {
    const days = ["2026-12-27", "2026-12-28", "2026-12-29"];
    const candidates = (candidate: (i: number) => string | null) => buildDailyReport({
      ...input, results: days.map((runDay, i) => row("4", runDay, { items: null, candidate: candidate(i) })),
    }, {}).promotionCandidates;
    expect(candidates(() => "2026-12-21")).toEqual(["aside-blind-reply-2026-12-21"]);
    expect(candidates((i) => (i < 2 ? "2026-12-21" : "2026-12-28"))).toEqual([]);
    expect(candidates(() => null)).toEqual([]);
  });

  it("renders short plain markdown with the no-change line", () => {
    const markdown = renderMarkdown(buildDailyReport(input, {}));
    expect(markdown).toContain("Ran 4 of 19.");
    expect(markdown).toContain("Promotion candidates: gate-reddit");
    expect(markdown).toContain("Experiments with no data: 1");
    expect(markdown).toContain("- firecrawl: 500 of 500 credits (stopped)");
    expect(markdown).toContain(
      "Nothing here changes the product. A candidate still needs the blind evaluation, the lift gate and Liam's approval.",
    );
    expect(markdown.split("\n").length).toBeLessThan(30);
  });

  it("says none when nothing happened", () => {
    const markdown = renderMarkdown(
      buildDailyReport({ day, experiments: [], results: [], budgets: [] }, {}),
    );
    expect(markdown).toContain("Ran 0 of 19.");
    expect(markdown).toContain("Wins: none");
  });
});

describe("experiments:report script", () => {
  const report = buildDailyReport(input, {});
  const env = {
    DATABASE_URL: "postgres://fake.invalid/x",
    CLIENT_ZERO_WORKSPACE_ID: "dc559c97-64e4-47a1-8e65-80b4408131ca",
  };

  it("renders a file offline without any database", async () => {
    const lines: string[] = [];
    await runReport(["--offline", "report.json"], {
      env: {},
      print: (line) => lines.push(line),
      readFile: async () => JSON.stringify(report),
      load: async () => {
        throw new Error("connected");
      },
    });
    expect(lines).toEqual([renderMarkdown(report)]);
  });

  it("reads the stored report for one workspace and day", async () => {
    const lines: string[] = [];
    const asked: unknown[] = [];
    const deps = {
      env,
      print: (line: string) => lines.push(line),
      readFile: async () => "",
      load: async (...args: string[]) => {
        asked.push(args);
        return args[2] === day ? report : null;
      },
    };
    await runReport(["--day", day], deps);
    expect(asked).toEqual([[env.DATABASE_URL, env.CLIENT_ZERO_WORKSPACE_ID, day]]);
    expect(lines).toEqual([renderMarkdown(report)]);
    await expect(runReport(["--day", "2026-01-01"], deps)).rejects.toThrow("No report");
    await expect(runReport(["--day", "yesterday"], deps)).rejects.toThrow("day");
    await expect(runReport(["--day", day], { ...deps, env: {} })).rejects.toThrow("Missing");
  });

  it("refuses a file that is not a report", async () => {
    const deps = {
      env: {},
      print: () => {},
      load: async () => null,
      readFile: async () => JSON.stringify({ ...report, wins: ["@someone said a thing"] }),
    };
    await expect(runReport(["--offline", "x"], deps)).rejects.toThrow();
  });
});
