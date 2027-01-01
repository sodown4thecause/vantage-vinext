/** Pure Search Console rules for one site and one window. No I/O. */

export type GscRow = { query: string; page: string; clicks: number; impressions: number; position: number };
export type GscRule = "striking_distance" | "high_impressions_low_ctr" | "declining";
export type GscOpportunity = {
  rule: GscRule;
  query: string;
  page: string;
  evidence: Record<string, number | boolean>;
  score: number;
};

/** Below this, most queries are hidden (docs/research/proof-geo-gsc.md GSC-06). */
export const THIN_SITE_CLICKS = 100;
const MIN_STRIKING_IMPRESSIONS = 50;
const MIN_CTR_IMPRESSIONS = 200;
const MIN_PREVIOUS_CLICKS = 10;
const MAX_PER_RULE = 100;

const DAY_MS = 86_400_000;

/** The window of the same length that ends the day before this one starts. Dates are inclusive. */
export function previousWindow(start: string, end: string): { start: string; end: string } {
  const from = Date.parse(`${start}T00:00:00Z`);
  const length = Date.parse(`${end}T00:00:00Z`) - from + DAY_MS;
  const day = (time: number) => new Date(time).toISOString().slice(0, 10);
  return { start: day(from - length), end: day(from - DAY_MS) };
}

export const isThinSite = (rows: readonly GscRow[]) =>
  rows.reduce((sum, row) => sum + row.clicks, 0) < THIN_SITE_CLICKS;

const key = (row: GscRow) => `${row.query}\u0000${row.page}`;
const ctrOf = (row: GscRow) => (row.impressions > 0 ? row.clicks / row.impressions : 0);

/** Sums visible query rows only. Google hides most queries on a thin site, so these are floors, flagged `thin`. */
function byPage(rows: readonly GscRow[]): GscRow[] {
  const pages = new Map<string, GscRow>();
  for (const row of rows) {
    const total = pages.get(row.page) ?? { query: "", page: row.page, clicks: 0, impressions: 0, position: 0 };
    const impressions = total.impressions + row.impressions;
    total.position = impressions
      ? (total.position * total.impressions + row.position * row.impressions) / impressions
      : 0;
    total.impressions = impressions;
    total.clicks += row.clicks;
    pages.set(row.page, total);
  }
  return [...pages.values()];
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function findGscOpportunities(current: readonly GscRow[], previous: readonly GscRow[]): GscOpportunity[] {
  const thin = isThinSite(current);
  const now = thin ? byPage(current) : current;
  const before = thin ? byPage(previous) : previous;

  // Rows with a handful of impressions are mostly 0% CTR and would drag the median to zero.
  const ctrs = new Map<number, number[]>();
  for (const row of now) {
    if (row.impressions < MIN_STRIKING_IMPRESSIONS) continue;
    const position = Math.round(row.position);
    ctrs.set(position, [...(ctrs.get(position) ?? []), ctrOf(row)]);
  }
  const medians = new Map([...ctrs].map(([position, values]) => [position, median(values)]));

  const found: GscOpportunity[] = [];
  const add = (rule: GscRule, row: GscRow, score: number, extra: Record<string, number> = {}) =>
    found.push({
      rule,
      query: row.query,
      page: row.page,
      score,
      evidence: {
        clicks: row.clicks, impressions: row.impressions, position: row.position,
        ctr: ctrOf(row), ...extra, thin,
      },
    });

  for (const row of now) {
    if (row.position >= 4 && row.position <= 15 && row.impressions >= MIN_STRIKING_IMPRESSIONS) {
      add("striking_distance", row, row.impressions);
    }
    const medianCtr = medians.get(Math.round(row.position));
    if (
      medianCtr !== undefined && row.position <= 10 && row.impressions >= MIN_CTR_IMPRESSIONS &&
      ctrOf(row) < 0.5 * medianCtr
    ) {
      add("high_impressions_low_ctr", row, row.impressions * (medianCtr - ctrOf(row)), { medianCtr });
    }
  }

  const latest = new Map(now.map((row) => [key(row), row]));
  for (const old of before) {
    if (old.clicks < MIN_PREVIOUS_CLICKS) continue;
    const row = latest.get(key(old)) ?? { ...old, clicks: 0, impressions: 0, position: 0 };
    // Integer form of "down 30% or more".
    if (row.clicks * 10 <= old.clicks * 7) {
      add("declining", row, old.clicks - row.clicks, { previousClicks: old.clicks });
    }
  }

  return (["striking_distance", "high_impressions_low_ctr", "declining"] as const).flatMap((rule) =>
    found.filter((item) => item.rule === rule).sort((a, b) => b.score - a.score).slice(0, MAX_PER_RULE));
}
