import { z } from "zod";
import { dailyLimit } from "./budget";
import { promotionCandidate } from "./decision";
import {
  BUDGET_PROVIDERS,
  ROUTINE_SLUGS,
  type BudgetProvider,
  type EvalStatus,
  type ExperimentSource,
  type Verdict,
} from "./types";

const NEON_RUNS = 10;
/** Runs on Fridays only; the other routines run daily. */
const FRIDAY_ROUTINE = "seo-geo-baseline";
const NOTICE =
  "Nothing here changes the product. A candidate still needs the blind evaluation, the lift gate and Liam's approval.";
const UNITS: Record<BudgetProvider, string> = {
  firecrawl: "credits",
  treg_free: "requests",
  treg_paid: "USD",
  dataforseo: "USD",
  anyapi: "USD",
  neon_gateway: "USD",
  cloudflare_gateway: "USD",
};

export type ReportResult = {
  experimentId: string;
  runDay: string;
  status: EvalStatus;
  verdict: Verdict | null;
  n: number;
  criticalRegressions: number;
  /** Which data the run used, as hashes. */
  items: string[] | null;
  /** Which change an Aside routine tested. Null when it only measures. */
  candidate: string | null;
};
export type ReportInput = {
  day: string;
  experiments: readonly { id: string; slug: string; source: ExperimentSource; minN: number }[];
  /** The 28 days ending on `day`, oldest first. */
  results: readonly ReportResult[];
  budgets: readonly { provider: BudgetProvider; used: number; limit: number; stopped: boolean }[];
};

const slugs = z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,99}$/));
const counts = z.record(z.string().regex(/^[a-z_]{1,20}$/), z.number());
const spend = z.object({ used: z.number(), limit: z.number(), stopped: z.boolean() });

export const dailyReportSchema = z.strictObject({
  day: z.iso.date(),
  targetRuns: z.number(),
  ran: z.number(),
  byStatus: counts,
  bySource: counts,
  wins: slugs,
  losses: slugs,
  promotionCandidates: slugs,
  noDataExperiments: z.number(),
  missingRoutines: slugs,
  spend: z.record(z.enum(BUDGET_PROVIDERS), spend),
});
export type DailyReport = z.infer<typeof dailyReportSchema>;

function candidatesOf(experiment: ReportInput["experiments"][number], results: readonly ReportResult[], day: string): string[] {
  const own = results.filter((result) => result.experimentId === experiment.id);
  if (experiment.source === "neon") return promotionCandidate(own, experiment.minN, day) ? [experiment.slug] : [];
  // A routine counts each item in one result only, so each day's result is its own data.
  return [...new Set(own.flatMap((result) => result.candidate ?? []))]
    .filter((candidate) => promotionCandidate(
      own.filter((result) => result.candidate === candidate).map((result) => ({ ...result, items: [result.runDay] })),
      experiment.minN,
      day,
    ))
    .map((candidate) => `${experiment.slug}-${candidate}`);
}

export function buildDailyReport(
  { day, experiments, results, budgets }: ReportInput,
  env: Record<string, string | undefined> = process.env,
): DailyReport {
  const byId = new Map(experiments.map((experiment) => [experiment.id, experiment]));
  const today = results.filter((result) => result.runDay === day && byId.has(result.experimentId));
  const ran = today.filter((result) => ["done", "no_data", "failed"].includes(result.status));
  const tally = (keys: string[]) =>
    keys.reduce<Record<string, number>>((out, key) => ({ ...out, [key]: (out[key] ?? 0) + 1 }), {});
  const slugsOf = (rows: readonly ReportResult[]) =>
    [...new Set(rows.map((row) => byId.get(row.experimentId)!.slug))].sort();
  const withData = new Set(
    today.filter((result) => result.status === "done").map((result) => result.experimentId),
  );
  const reported = new Set(slugsOf(today));
  const friday = new Date(`${day}T00:00:00Z`).getUTCDay() === 5;
  const expected = ROUTINE_SLUGS.filter((routine) => friday || routine !== FRIDAY_ROUTINE);

  return {
    day,
    targetRuns: NEON_RUNS + expected.length,
    ran: ran.length,
    byStatus: tally(today.map((result) => result.status)),
    bySource: tally(ran.map((result) => byId.get(result.experimentId)!.source)),
    wins: slugsOf(today.filter((result) => result.verdict === "win")),
    losses: slugsOf(today.filter((result) => result.verdict === "loss")),
    promotionCandidates: experiments.flatMap((experiment) => candidatesOf(experiment, results, day)).sort(),
    noDataExperiments: new Set(
      today
        .filter((result) => result.status === "no_data" && !withData.has(result.experimentId))
        .map((result) => result.experimentId),
    ).size,
    missingRoutines: expected.filter((routine) => !reported.has(`aside-${routine}`)),
    spend: Object.fromEntries(
      BUDGET_PROVIDERS.map((provider) => {
        const row = budgets.find((budget) => budget.provider === provider);
        return [
          provider,
          row
            ? { used: row.used, limit: row.limit, stopped: row.stopped }
            : { used: 0, limit: dailyLimit(provider, env), stopped: false },
        ];
      }),
    ) as DailyReport["spend"],
  };
}

export function renderMarkdown(report: DailyReport): string {
  const list = (items: readonly string[]) => items.join(", ") || "none";
  const tally = (values: Record<string, number>) =>
    list(Object.entries(values).map(([key, value]) => `${key} ${value}`));
  const amount = (value: number) => Number(value.toFixed(4));
  return [
    `# Experiments ${report.day}`,
    "",
    `Ran ${report.ran} of ${report.targetRuns}.`,
    `By status: ${tally(report.byStatus)}`,
    `By source: ${tally(report.bySource)}`,
    `Wins: ${list(report.wins)}`,
    `Losses: ${list(report.losses)}`,
    `Promotion candidates: ${list(report.promotionCandidates)}`,
    `Experiments with no data: ${report.noDataExperiments}`,
    `Routines that did not report: ${list(report.missingRoutines)}`,
    "",
    "## Spend",
    "",
    ...BUDGET_PROVIDERS.map((provider) => {
      const { used, limit, stopped } = report.spend[provider];
      return `- ${provider}: ${amount(used)} of ${amount(limit)} ${UNITS[provider]}${stopped ? " (stopped)" : ""}`;
    }),
    "",
    NOTICE,
  ].join("\n");
}
