/**
 * The ten question reports: deterministic reads of stored rows, one workspace
 * at a time. Nothing is invented: a missing table (42P01) or no rows becomes a
 * Gap. Every statement filters on workspace_id.
 */
import { getDb } from "@/lib/db/client";
import { SYNC_ROW_LIMIT } from "@/lib/integrations/google-search-console/sync";
import { getOnboarding as defaultGetOnboarding } from "@/lib/onboarding/store";
import type { OnboardingAnswers } from "@/lib/onboarding/types";
import { previousWindow } from "@/lib/seo/gsc-opportunities";
import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";
import { memoryBackend } from "@/lib/workspace/access";
import type { Gap, Measure, QuestionId, QuestionReport } from "./types";

export type SqlQuery = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>;
export type ReportDeps = {
  sql?: SqlQuery;
  getOnboarding?: (workspaceId: string) => Promise<{ answers: OnboardingAnswers } | null>;
};
export type ReportInput = { workspaceId: string; question: QuestionId; clickLossPercent?: number };

const defaultSql: SqlQuery = async (strings, ...values) => {
  if (memoryBackend()) return [];
  const client = (getDb() as unknown as { $client: SqlQuery }).$client;
  return client(strings, ...values);
};

type Context = {
  workspaceId: string;
  sql: SqlQuery;
  answers: () => Promise<OnboardingAnswers>;
  clickLossPercent: number;
};
type Body = Partial<Pick<QuestionReport, "measures" | "tables" | "series" | "gaps" | "asOf">>;
type Row = Record<string, unknown>;

const isMissingTable = (error: unknown) => (error as { code?: unknown } | null)?.code === "42P01";

/** Rows, or none when the table does not exist yet. Other failures surface. */
async function rows(query: Promise<unknown[]>): Promise<Row[]> {
  try {
    return (await query) as Row[];
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

/* ---------------------------------- helpers ------------------------------- */

const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const str = (value: unknown) => (typeof value === "string" ? value : "");
const clip = (value: unknown, max = 90) => {
  const text = str(value).replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
};
const round1 = (value: number) => Math.round(value * 10) / 10;
const percentOf = (part: number, whole: number) => (whole > 0 ? round1((part / whole) * 100) : 0);
const time = (value: unknown) => (value instanceof Date ? value.getTime() : Date.parse(str(value)));
const isoOrNull = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const latestOf = (values: unknown[]) => {
  const stamps = values.map(time).filter(Number.isFinite);
  return stamps.length ? isoOrNull(Math.max(...stamps)) : null;
};
const measure = (label: string, value: number, unit: Measure["unit"], basis: Measure["basis"] = "measured", note?: string): Measure =>
  ({ label, value, unit, basis, ...(note ? { note } : {}) });
const gap = (missing: string, fix: string, action: Gap["action"]): Gap => ({ missing, fix, action });

const CONNECT_GSC = gap("Search Console data", "Connect Search Console so clicks and impressions can be read.", "connect_search_console");
const RUN_CHECK = gap("AI answer checks", "Run an AI answer check.", "run_ai_check");
const RUN_SCAN = gap("Picked threads", "Run a scan.", "run_scan");
const OUTCOMES = gap("Recorded outcomes", "Record what happened after a reply.", "record_outcomes");

/** Nearest-rank percentile of an unsorted list. */
function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}
/** Middle value; the mean of the two middle values for an even count. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function host(value: unknown): string | null {
  const text = str(value).trim();
  const url = parseSafeHttpUrl(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  return url && url.hostname.includes(".") ? url.hostname.replace(/^www\./, "") : null;
}

/** Places a founder can take part in themselves. */
const INFLUENCE_DOMAINS = ["reddit.com", "x.com", "twitter.com", "github.com", "news.ycombinator.com", "linkedin.com", "dev.to", "stackoverflow.com", "youtube.com", "medium.com", "producthunt.com", "quora.com", "indiehackers.com"];
const within = (domain: string, root: string) => domain === root || domain.endsWith(`.${root}`);

async function workspaceFacts(ctx: Context): Promise<Row | undefined> {
  const found = await rows(ctx.sql`
    select product, audience, competitors, website from workspace_context
     where workspace_id = ${ctx.workspaceId}::uuid`);
  return found[0];
}

/* -------------------------------- AI answers ------------------------------ */

/** The newest answer for each engine, kind and prompt. */
function latestChecks(ctx: Context) {
  return rows(ctx.sql`
    select distinct on (engine, kind, prompt) engine, kind, prompt, answer,
           brand_mentioned as "brandMentioned", cited_urls as "citedUrls", checked_at as "checkedAt"
      from ai_answer_checks
     where workspace_id = ${ctx.workspaceId}::uuid
     order by engine, kind, prompt, checked_at desc
     limit 200`);
}

/**
 * share(engine) = latest category checks mentioning the brand / latest category
 * checks * 100. Brand checks name the brand in the question, so they are left to
 * brand_accuracy. citations(domain) = latest checks citing that domain.
 */
async function aiPresence(ctx: Context): Promise<Body> {
  const checks = await latestChecks(ctx);
  const category = checks.filter((check) => check.kind === "category");
  if (!category.length) return { gaps: [{ ...RUN_CHECK, missing: "Category AI answer checks" }] };

  const own = host((await workspaceFacts(ctx))?.website);
  const engines = [...new Set(category.map((check) => str(check.engine)))].sort();
  const counts = new Map<string, number>();
  for (const check of category) {
    const cited = Array.isArray(check.citedUrls) ? check.citedUrls : [];
    for (const domain of new Set(cited.map(host))) if (domain) counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  const control = (domain: string) =>
    own && within(domain, own) ? "ours" : INFLUENCE_DOMAINS.some((root) => within(domain, root)) ? "influence" : "none";
  const cited = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const citing = (kind: string) => cited.filter(([domain]) => control(domain) === kind).reduce((sum, [, count]) => sum + count, 0);
  const shares = engines.map((engine) => {
    const mine = category.filter((check) => check.engine === engine);
    return { engine, checks: mine.length, mentions: mine.filter((check) => check.brandMentioned === true).length };
  });

  return {
    measures: [
      ...shares.map((s) => measure(`${s.engine}: answers mentioning you`, percentOf(s.mentions, s.checks), "percent", "measured", `${s.mentions} of ${s.checks} latest checks`)),
      measure("Citations of your own domain", citing("ours"), "count"),
      measure("Citations of places you can take part in", citing("influence"), "count"),
    ],
    tables: cited.length
      ? [{ title: "Top cited domains", columns: ["Domain", "Citations", "Control"], rows: cited.slice(0, 10).map(([domain, count]) => [domain, count, control(domain)]) }]
      : [],
    gaps: own ? [] : [gap("Your website", "Confirm your website so your own citations can be counted.", "none")],
    asOf: latestOf(category.map((check) => check.checkedAt)),
  };
}

/** Brand answers beside confirmed facts. No string matching decides accuracy. */
async function brandAccuracy(ctx: Context): Promise<Body> {
  const checks = (await latestChecks(ctx)).filter((check) => check.kind === "brand");
  if (!checks.length) return { gaps: [{ ...RUN_CHECK, missing: "Brand AI answer checks" }] };
  const facts = await workspaceFacts(ctx);
  const confirmed = [
    ["Product", clip(facts?.product, 200)],
    ["Audience", clip(facts?.audience, 200)],
    ["Website", clip(facts?.website, 120)],
    ["Competitors", clip(Array.isArray(facts?.competitors) ? facts.competitors.join(", ") : "", 200)],
  ].filter(([, value]) => value);
  return {
    measures: [measure("Brand answers to read", Math.min(checks.length, 4), "count")],
    tables: [
      { title: "Confirmed facts", columns: ["Fact", "Value"], rows: confirmed },
      { title: "Latest brand answers (compare them with the facts)", columns: ["Engine", "Question", "Answer"], rows: checks.slice(0, 4).map((c) => [str(c.engine), clip(c.prompt), clip(c.answer, 500)]) },
    ],
    gaps: confirmed.length ? [] : [gap("Confirmed profile", "Confirm your product details so answers can be compared.", "none")],
    asOf: latestOf(checks.map((check) => check.checkedAt)),
  };
}

/* ------------------------------ Search Console ---------------------------- */

/** The newest window held for the property the workspace selected, or for any when none is. */
async function latestWindow(ctx: Context) {
  const [found] = await rows(ctx.sql`
    select site_url as "siteUrl", day_start::text as "start", day_end::text as "end"
      from gsc_query_snapshots
     where workspace_id = ${ctx.workspaceId}::uuid
       and (site_url in (select selected_site_url from google_search_console_connections where workspace_id = ${ctx.workspaceId}::uuid)
        or not exists (select 1 from google_search_console_connections where workspace_id = ${ctx.workspaceId}::uuid and selected_site_url is not null))
     order by day_end desc, day_start desc, site_url
     limit 1`);
  return found ? { siteUrl: str(found.siteUrl), start: str(found.start), end: str(found.end) } : null;
}

/** Commercial intent, rule based: a buying word, or the name of a known competitor. */
const COMMERCIAL = /\b(best|top|vs|versus|alternatives?|compare|comparison|pricing|price|cost|cheap|buy|software|tools?|apps?|platform|services?|agency|reviews?)\b/i;

/**
 * commercial clicks = sum of clicks over the top 20 commercial queries by clicks
 * lost clicks       = round(commercial clicks * cut / 100), cut 10..60, default 40
 * value             = lost clicks * value per visit (USD)
 */
async function overviewExposure(ctx: Context): Promise<Body> {
  const window = await latestWindow(ctx);
  if (!window) return { gaps: [CONNECT_GSC] };
  // shortcut: one property, at most 5000 rows by clicks; aggregate in SQL if sites outgrow it.
  const found = await rows(ctx.sql`
    select query, page, clicks, impressions from gsc_query_snapshots
     where workspace_id = ${ctx.workspaceId}::uuid and site_url = ${window.siteUrl}
       and day_start = ${window.start}::date and day_end = ${window.end}::date
     order by clicks desc, impressions desc
     limit 5000`);
  const facts = await workspaceFacts(ctx);
  const competitors = (Array.isArray(facts?.competitors) ? facts.competitors : []).map((name) => str(name).toLowerCase()).filter((name) => name.length > 2);
  const commercial = found.filter((row) => {
    const query = str(row.query).toLowerCase();
    return COMMERCIAL.test(query) || competitors.some((name) => query.includes(name));
  });
  const byQuery = new Map<string, number>();
  for (const row of commercial) byQuery.set(str(row.query), (byQuery.get(str(row.query)) ?? 0) + num(row.clicks));
  const top = [...byQuery].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 20);
  if (!top.length) return { gaps: [gap("Commercial queries in Search Console", "No query with buying words or competitor names earned data in this window.", "none")], asOf: window.end };

  const cut = ctx.clickLossPercent;
  const lost = (clicks: number) => Math.round((clicks * cut) / 100);
  const total = top.reduce((sum, [, clicks]) => sum + clicks, 0);
  const value = (await ctx.answers()).valuePerVisitUsd;
  const priced = typeof value === "number" && value > 0 ? value : null;
  const money = (clicks: number) => Math.round(lost(clicks) * (priced ?? 0) * 100) / 100;

  const kept = new Set(top.map(([query]) => query));
  const pages = new Map<string, number>();
  for (const row of commercial) if (kept.has(str(row.query))) pages.set(str(row.page), (pages.get(str(row.page)) ?? 0) + num(row.clicks));
  const earning = [...pages].filter(([, clicks]) => clicks > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);

  const note = `Assumes ${cut}% of clicks are lost to AI overviews. ${window.start} to ${window.end}.`;
  return {
    measures: [
      measure("Clicks from top commercial queries", total, "count"),
      measure("Clicks that could be lost", lost(total), "count", "estimate", note),
      ...(priced ? [measure("Value of the clicks that could be lost", money(total), "usd", "estimate", `At $${priced} per visit`)] : []),
    ],
    tables: [
      {
        title: "Top commercial queries",
        columns: ["Query", "Clicks", "Estimated clicks lost", ...(priced ? ["Estimated value lost (USD)"] : [])],
        rows: top.map(([query, clicks]) => [clip(query, 70), clicks, lost(clicks), ...(priced ? [money(clicks)] : [])]),
      },
      ...(earning.length ? [{ title: "Pages that still earn clicks", columns: ["Page", "Clicks"], rows: earning.map(([page, clicks]) => [clip(page), clicks]) }] : []),
    ],
    gaps: [
      ...(priced ? [] : [gap("Value per visit", "Add roughly what one search visit is worth in your profile to put a value on this.", "edit_profile")]),
      ...(found.length >= SYNC_ROW_LIMIT ? [CUT_OFF] : []),
    ],
    asOf: window.end,
  };
}

type PageWindow = { page: string; start: string; end: string; clicks: number; impressions: number; rows: number };
const MAX_PAGE_ROWS = 20_000;
/** Google returned as many rows as were asked for, so pages may be missing from the end. */
const cutOff = (list: PageWindow[]) => list.reduce((total, r) => total + r.rows, 0) >= SYNC_ROW_LIMIT;
const CUT_OFF = gap("All Search Console rows for this period", `Only the top ${SYNC_ROW_LIMIT} rows by clicks are held, so a page that is not listed may still get impressions.`, "none");

/** Page totals for every window held for the newest property. */
async function pageWindows(ctx: Context) {
  const latest = await latestWindow(ctx);
  if (!latest) return null;
  const found = await rows(ctx.sql`
    select page, day_start::text as "start", day_end::text as "end",
           sum(clicks)::int as clicks, sum(impressions)::int as impressions, count(*)::int as rows
      from gsc_query_snapshots
     where workspace_id = ${ctx.workspaceId}::uuid and site_url = ${latest.siteUrl}
     group by page, day_start, day_end
     order by day_end desc, impressions desc
     limit ${MAX_PAGE_ROWS}`);
  const all: PageWindow[] = found.map((r) => ({ page: str(r.page), start: str(r.start), end: str(r.end), clicks: num(r.clicks), impressions: num(r.impressions), rows: num(r.rows) }));
  return { latest, all, current: all.filter((r) => r.start === latest.start && r.end === latest.end) };
}

const QUERY_NOTE = "Summed from query rows, so queries Search Console hides are not counted.";

/**
 * previous = the window of the same length ending the day before the latest one.
 * change(page) = current clicks - previous clicks; falling means change < 0.
 * decay rate = max(0, previous total - current total) / previous total * 100.
 */
async function contentDecay(ctx: Context): Promise<Body> {
  const data = await pageWindows(ctx);
  if (!data) return { gaps: [CONNECT_GSC] };
  const before = previousWindow(data.latest.start, data.latest.end);
  const previous = data.all.filter((r) => r.start === before.start && r.end === before.end);
  if (!previous.length) {
    return { gaps: [gap("A second period of Search Console data", `Data for ${before.start} to ${before.end} is needed to compare.`, "connect_search_console")], asOf: data.latest.end };
  }
  const now = new Map(data.current.map((r) => [r.page, r.clicks]));
  const sum = (list: PageWindow[]) => list.reduce((total, r) => total + r.clicks, 0);
  const was = sum(previous);
  const is = sum(data.current);
  const partial = cutOff(data.current);
  const falling = previous
    // Absent from a cut-off window is unknown, not zero.
    .filter((r) => !partial || now.has(r.page))
    .map((r) => [r.page, r.clicks, now.get(r.page) ?? 0] as const)
    .filter(([, old, current]) => current < old)
    .sort((a, b) => a[2] - a[1] - (b[2] - b[1]) || a[0].localeCompare(b[0]));
  return {
    measures: [
      measure("Page clicks this period", is, "count", "measured", `${data.latest.start} to ${data.latest.end}. ${QUERY_NOTE}`),
      measure("Page clicks previous period", was, "count", "measured", `${before.start} to ${before.end}`),
      measure("Falling pages", falling.length, "count"),
      measure("Decay rate", percentOf(Math.max(0, was - is), was), "percent"),
    ],
    tables: falling.length
      ? [{ title: "Falling pages", columns: ["Page", "Previous clicks", "Current clicks", "Change"], rows: falling.slice(0, 10).map(([page, old, current]) => [clip(page), old, current, current - old]) }]
      : [],
    series: [{ title: "Page clicks by period", unit: "count", points: [{ label: before.end, value: was }, { label: data.latest.end, value: is }] }],
    gaps: partial || cutOff(previous) ? [CUT_OFF] : [],
    asOf: data.latest.end,
  };
}

const cluster = (page: string) => `/${parseSafeHttpUrl(page)?.pathname.split("/")[1] ?? ""}`;

/**
 * no clicks = impressions > 0 and clicks = 0 in the latest window.
 * none at all = seen in an earlier window, absent from the latest one.
 * cluster = first path segment. days held = latest day_end - earliest day_start + 1.
 */
async function killCriteria(ctx: Context): Promise<Body> {
  const data = await pageWindows(ctx);
  if (!data) return { gaps: [CONNECT_GSC] };
  const seen = new Set(data.current.map((r) => r.page));
  const noClicks = data.current.filter((r) => r.impressions > 0 && r.clicks === 0).sort((a, b) => b.impressions - a.impressions || a.page.localeCompare(b.page));
  const partial = cutOff(data.current);
  const gone = partial ? [] : [...new Set(data.all.filter((r) => !seen.has(r.page)).map((r) => r.page))].sort();
  const clusters = new Map<string, { pages: number; clicks: number; impressions: number }>();
  for (const r of data.current) {
    const total = clusters.get(cluster(r.page)) ?? { pages: 0, clicks: 0, impressions: 0 };
    clusters.set(cluster(r.page), { pages: total.pages + 1, clicks: total.clicks + r.clicks, impressions: total.impressions + r.impressions });
  }
  const quiet = [...clusters].filter(([, c]) => c.clicks === 0).sort((a, b) => b[1].impressions - a[1].impressions);
  const first = data.all.reduce((min, r) => (r.start < min ? r.start : min), data.latest.start);
  const days = Math.round((Date.parse(data.latest.end) - Date.parse(first)) / 86_400_000) + 1;
  const tables: QuestionReport["tables"] = [];
  if (noClicks.length) tables.push({ title: "Pages with impressions and no clicks", columns: ["Page", "Impressions"], rows: noClicks.slice(0, 10).map((r) => [clip(r.page), r.impressions]) });
  if (gone.length) tables.push({ title: "Pages with no impressions in the latest window", columns: ["Page"], rows: gone.slice(0, 10).map((page) => [clip(page)]) });
  if (quiet.length) tables.push({ title: "Page groups with no clicks", columns: ["Group", "Pages", "Impressions"], rows: quiet.slice(0, 10).map(([name, c]) => [clip(name, 60), c.pages, c.impressions]) });
  return {
    measures: [
      measure("Days of data held", days, "days"),
      measure("Pages with impressions and no clicks", noClicks.length, "count", "measured", `${data.latest.start} to ${data.latest.end}. ${QUERY_NOTE}`),
      ...(partial ? [] : [measure("Pages with no impressions in the latest window", gone.length, "count")]),
    ],
    tables,
    gaps: [
      ...(days < 180 ? [gap("Six months of data", `Six months of data is not available: ${days} days are held. Treat this as a watch list, not a verdict.`, "none")] : []),
      ...(partial ? [CUT_OFF] : []),
    ],
    asOf: data.latest.end,
  };
}

/* ------------------------------ threads and replies ----------------------- */

const sourceUrlKey = (value: unknown) => str(value).replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "").toLowerCase();

const MAX_DECISIONS = 2_000;
const MAX_WATCHES = 500;
const MAX_PICKS = 2_000;

function decisions(ctx: Context) {
  return rows(ctx.sql`
    select d.action, t.url, t.source
      from thread_decisions d
      join threads t on t.id = d.thread_id and t.workspace_id = d.workspace_id
     where d.workspace_id = ${ctx.workspaceId}::uuid and t.mocked = false
     limit ${MAX_DECISIONS}`);
}

/** outcomes recorded = outcome signals across follow-up watches. */
async function outcomes(ctx: Context) {
  const watches = await rows(ctx.sql`
    select thread_permalink as "threadPermalink", outcomes from followup_watches
     where workspace_id = ${ctx.workspaceId}::uuid
     limit ${MAX_WATCHES}`);
  const found: { signal: string; url: string }[] = [];
  for (const watch of watches) {
    const recorded = watch.outcomes && typeof watch.outcomes === "object" ? Object.keys(watch.outcomes) : [];
    for (const signal of recorded) found.push({ signal, url: sourceUrlKey(watch.threadPermalink) });
  }
  return { found, watches: watches.length };
}

/** Counts from a capped read are a floor, so say so. */
const threadLimits = (made: unknown[], watches: number): Gap[] => [
  ...(made.length >= MAX_DECISIONS ? [gap("All thread decisions", `Only ${MAX_DECISIONS} decisions were read, so these counts are too low.`, "none")] : []),
  ...(watches >= MAX_WATCHES ? [gap("All recorded outcomes", `Only ${MAX_WATCHES} followed threads were read, so outcomes may be missing.`, "none")] : []),
];

const tally = (values: string[]) => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

const MIN_OUTCOMES = 20;

async function pipelineThreads(ctx: Context): Promise<Body> {
  const made = await decisions(ctx);
  const { found, watches } = await outcomes(ctx);
  const gaps: Gap[] = threadLimits(made, watches);
  if (!made.length) gaps.push(RUN_SCAN);
  if (found.length < MIN_OUTCOMES) gaps.push({ ...OUTCOMES, missing: `${MIN_OUTCOMES} recorded outcomes are needed before comparing what leads to them` });
  gaps.push(gap("Sales or signup data", "No pipeline data is connected, so threads cannot be linked to sales.", "none"));
  if (!made.length && !found.length) return { gaps };
  const tables: QuestionReport["tables"] = [];
  if (found.length) tables.push({ title: "Outcomes by kind", columns: ["Outcome", "Count"], rows: tally(found.map((o) => o.signal)) });
  if (found.length >= MIN_OUTCOMES) {
    const bySource = new Map(made.map((d) => [sourceUrlKey(d.url), str(d.source)]));
    tables.push({ title: "Outcomes by source (counts, not cause)", columns: ["Source", "Outcomes"], rows: tally(found.map((o) => bySource.get(o.url) ?? "unmatched")) });
  }
  return {
    measures: [
      measure("Outcomes recorded", found.length, "count"),
      measure("Replies you used or edited", made.filter((d) => d.action === "use" || d.action === "edit").length, "count"),
    ],
    tables,
    gaps,
  };
}

/**
 * used share is not reported as success. edited share = edit / (use + edit) * 100.
 * No conversion claim is made.
 */
async function replyQuality(ctx: Context): Promise<Body> {
  const made = await decisions(ctx);
  const { found, watches } = await outcomes(ctx);
  if (!made.length) return { gaps: [RUN_SCAN, OUTCOMES] };
  const count = (action: string) => made.filter((d) => d.action === action).length;
  const [used, edited] = [count("use"), count("edit")];
  return {
    measures: [
      measure("Replies used as drafted", used, "count"),
      measure("Replies edited", edited, "count"),
      measure("Threads skipped", count("skip"), "count"),
      measure("Good threads you passed on", count("not_for_me"), "count"),
      ...(used + edited ? [measure("Edited share", percentOf(edited, used + edited), "percent")] : []),
      measure("Outcomes recorded", found.length, "count"),
    ],
    tables: found.length ? [{ title: "Outcomes by kind", columns: ["Outcome", "Count"], rows: tally(found.map((o) => o.signal)) }] : [],
    gaps: [...threadLimits(made, watches), ...(found.length ? [] : [OUTCOMES])],
  };
}

/** UTC buckets: weekend is Saturday or Sunday; overnight is 22:00 to 06:00 on weekdays. */
function postedBucket(ms: number): string {
  const date = new Date(ms);
  if (date.getUTCDay() === 0 || date.getUTCDay() === 6) return "Weekend";
  return date.getUTCHours() >= 22 || date.getUTCHours() < 6 ? "Weekday overnight" : "Weekday daytime";
}

/**
 * posted to picked = first pick time - posted time. picked to decided = decision
 * time - first pick time. Minutes; negative gaps are ignored. 90th percentile is
 * nearest-rank. false positive rate = skips / decided * 100.
 */
async function listeningLatency(ctx: Context): Promise<Body> {
  const found = await rows(ctx.sql`
    select t.posted_at as "postedAt", p.picked_at as "pickedAt", d.created_at as "decidedAt",
           d.action, d.skip_reason as "skipReason"
      from threads t
      join (select thread_id, min(created_at) as picked_at from scan_picks
             where workspace_id = ${ctx.workspaceId}::uuid group by thread_id) p on p.thread_id = t.id
      left join thread_decisions d on d.thread_id = t.id and d.workspace_id = t.workspace_id
     where t.workspace_id = ${ctx.workspaceId}::uuid and t.mocked = false
     order by p.picked_at desc
     limit ${MAX_PICKS}`);
  if (!found.length) return { gaps: [RUN_SCAN] };
  const minutes = (from: unknown, to: unknown) => {
    const value = Math.round((time(to) - time(from)) / 60_000);
    return Number.isFinite(value) && value >= 0 ? value : null;
  };
  const known = (values: (number | null)[]) => values.filter((v): v is number => v !== null);
  const picked = known(found.map((r) => minutes(r.postedAt, r.pickedAt)));
  const decided = found.filter((r) => typeof r.action === "string");
  const answered = known(decided.map((r) => minutes(r.pickedAt, r.decidedAt)));
  const skips = decided.filter((r) => r.action === "skip");
  const stats = (label: string, values: number[]) => values.length
    ? [measure(`Median minutes, ${label}`, median(values), "minutes"), measure(`90th percentile minutes, ${label}`, percentile(values, 90), "minutes")]
    : [];
  const buckets = ["Weekday daytime", "Weekday overnight", "Weekend"].flatMap((name) => {
    const values = known(found.filter((r) => postedBucket(time(r.postedAt)) === name).map((r) => minutes(r.postedAt, r.pickedAt)));
    return values.length ? [[name, values.length, median(values)]] : [];
  });
  return {
    measures: [
      ...stats("posted to picked", picked),
      ...stats("picked to decided", answered),
      ...(decided.length ? [measure("False positive rate (skipped / decided)", percentOf(skips.length, decided.length), "percent")] : []),
    ],
    tables: [
      { title: "When threads were posted (UTC)", columns: ["Window", "Threads", "Median minutes to pick"], rows: buckets },
      ...(skips.length ? [{ title: "Skip reasons", columns: ["Reason", "Skips"], rows: tally(skips.map((r) => str(r.skipReason) || "none given")) }] : []),
    ],
    gaps: [
      ...(decided.length ? [] : [gap("Decisions on picked threads", "Use, edit or skip picked threads.", "record_outcomes")]),
      ...(found.length >= MAX_PICKS ? [gap("All picked threads", `These times cover the newest ${MAX_PICKS} picks only.`, "none")] : []),
    ],
    asOf: latestOf(found.map((r) => r.pickedAt)),
  };
}

/* ---------------------------------- the rest ------------------------------ */

/** proof on file = onboarding proof answer is not blank; evidence = stored items. */
async function originalData(ctx: Context): Promise<Body> {
  const proof = (await ctx.answers()).proof?.trim() ?? "";
  const found = await rows(ctx.sql`
    select source, count(*)::int as count, max(created_at) as latest from evidence
     where workspace_id = ${ctx.workspaceId}::uuid
     group by source order by count desc, source limit 8`);
  const total = found.reduce((sum, r) => sum + num(r.count), 0);
  return {
    measures: [measure("Proof answer on file", proof ? 1 : 0, "count"), measure("Evidence items", total, "count")],
    tables: [
      ...(proof ? [{ title: "Your proof answer", columns: ["Proof"], rows: [[clip(proof, 500)]] }] : []),
      ...(found.length ? [{ title: "Evidence by source", columns: ["Source", "Items"], rows: found.map((r) => [clip(r.source, 40), num(r.count)]) }] : []),
    ],
    gaps: proof ? [] : [gap("Proof you can stand behind", "Add original data, a named method or first-hand results.", "add_proof")],
    asOf: latestOf(found.map((r) => r.latest)),
  };
}

const REPORTS: Record<QuestionId, { title: string; topics: string[]; build: (ctx: Context) => Promise<Body> }> = {
  ai_presence: { title: "Where AI answers mention you", topics: ["ai-citation-drivers", "reddit-ai-answers"], build: aiPresence },
  overview_exposure: { title: "Exposure to AI overviews", topics: ["ai-overview-click-loss", "ai-overview-optimisation"], build: overviewExposure },
  original_data: { title: "Original data you can publish", topics: ["original-data-citations"], build: originalData },
  brand_accuracy: { title: "What AI answers say about you", topics: ["brand-facts-correction"], build: brandAccuracy },
  pipeline_threads: { title: "Threads and outcomes", topics: ["thread-attribution"], build: pipelineThreads },
  listening_latency: { title: "How quickly you reach threads", topics: ["response-time", "listening-signal-noise"], build: listeningLatency },
  reply_quality: { title: "Reply quality", topics: ["reply-usefulness"], build: replyQuality },
  public_or_dm: { title: "Reply in public or by direct message", topics: ["public-vs-dm", "unsolicited-dm", "escalation"], build: async () => ({}) },
  content_decay: { title: "Content that is losing clicks", topics: ["content-decay-refresh", "datemodified-freshness"], build: contentDecay },
  kill_criteria: { title: "What to stop or prune", topics: ["kill-criteria", "content-pruning"], build: killCriteria },
};

export async function getQuestionReport(input: ReportInput, deps: ReportDeps = {}): Promise<QuestionReport> {
  const load = deps.getOnboarding ?? defaultGetOnboarding;
  const report = REPORTS[input.question];
  const body = await report.build({
    workspaceId: input.workspaceId,
    sql: deps.sql ?? defaultSql,
    answers: async () => {
      try {
        return (await load(input.workspaceId))?.answers ?? {};
      } catch (error) {
        if (isMissingTable(error)) return {};
        throw error;
      }
    },
    clickLossPercent: Math.min(60, Math.max(10, input.clickLossPercent ?? 40)),
  });
  return {
    question: input.question,
    title: report.title,
    measures: body.measures ?? [],
    tables: body.tables ?? [],
    series: body.series ?? [],
    gaps: body.gaps ?? [],
    guidanceTopics: report.topics,
    asOf: body.asOf ?? null,
  };
}
