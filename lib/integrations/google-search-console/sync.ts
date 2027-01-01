/**
 * Copies a workspace's own Search Console numbers into gsc_query_snapshots (the
 * input of functions/gscopportunities.ts) and writes a short summary into
 * evidence. Two API calls, free of charge, at most SYNC_ROW_LIMIT rows per window.
 */
import { and, eq, max, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { gscQuerySnapshots } from "@/lib/db/schema";
import { ingestEvidence } from "@/lib/rag/ingest";
import { previousWindow } from "@/lib/seo/gsc-opportunities";
import { memoryBackend } from "@/lib/workspace/access";
import { getGscConnectionStore } from "./connections";
import { getGscService, type GscService } from "./service";

const DAY_MS = 86_400_000;
/** Search Console takes up to three days to finish a day's numbers. */
const DATA_LAG_DAYS = 3;
const WINDOW_DAYS = 28;
const SUMMARY_TTL_DAYS = 8;
/** Refresh once the stored window ends this many days before the newest complete day. */
const STALE_DAYS = 7;
const INSERT_BATCH = 500;
/** Rows come by clicks, so a full window has lost its quietest pages. Readers must say so. */
export const SYNC_ROW_LIMIT = 5_000;
const TOP = 10;

export type SnapshotRow = typeof gscQuerySnapshots.$inferInsert;
export type SyncDeps = {
  gsc?: Pick<GscService, "performance">;
  snapshots?: (rows: SnapshotRow[]) => Promise<void>;
  ingest?: typeof ingestEvidence;
  now?: () => Date;
};
export type SyncResult = { ok: true; rows: number; snapshotsSaved: boolean } | { ok: false };

const memorySnapshots: SnapshotRow[] = [];
export const hasMemorySnapshots = (workspaceId: string) => memorySnapshots.some((row) => row.workspaceId === workspaceId);

async function saveSnapshots(rows: SnapshotRow[]): Promise<void> {
  if (memoryBackend()) {
    memorySnapshots.push(...rows);
    return;
  }
  for (let start = 0; start < rows.length; start += INSERT_BATCH) {
    await getDb().insert(gscQuerySnapshots).values(rows.slice(start, start + INSERT_BATCH)).onConflictDoUpdate({
      target: [gscQuerySnapshots.workspaceId, gscQuerySnapshots.siteUrl, gscQuerySnapshots.query, gscQuerySnapshots.page,
        gscQuerySnapshots.dayStart, gscQuerySnapshots.dayEnd],
      set: {
        clicks: sql`excluded.clicks`, impressions: sql`excluded.impressions`,
        position: sql`excluded.position`, ctr: sql`excluded.ctr`,
      },
    });
  }
}

const day = (time: number) => new Date(time).toISOString().slice(0, 10);
/** Queries are typed by strangers: one line each, clipped. */
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 160);

function totals(rows: SnapshotRow[], by: "query" | "page") {
  const sums = new Map<string, { clicks: number; impressions: number }>();
  for (const row of rows) {
    const sum = sums.get(row[by]) ?? { clicks: 0, impressions: 0 };
    sums.set(row[by], { clicks: sum.clicks + row.clicks, impressions: sum.impressions + row.impressions });
  }
  return sums;
}

function summarise(site: string, current: SnapshotRow[], previous: SnapshotRow[], window: { start: string; end: string }) {
  const sum = (rows: SnapshotRow[]) => {
    const clicks = rows.reduce((total, row) => total + row.clicks, 0);
    const impressions = rows.reduce((total, row) => total + row.impressions, 0);
    return `${clicks} clicks, ${impressions} impressions`;
  };
  const top = (by: "query" | "page") => [...totals(current, by)]
    .sort((a, b) => b[1].clicks - a[1].clicks || b[1].impressions - a[1].impressions)
    .slice(0, TOP)
    .map(([name, value]) => `- ${oneLine(name)}: ${value.clicks} clicks, ${value.impressions} impressions`);
  const now = totals(current, "page");
  const drops = [...totals(previous, "page")]
    // Absent from a cut-off window is unknown, not zero.
    .filter(([page]) => current.length < SYNC_ROW_LIMIT || now.has(page))
    .map(([page, value]) => ({ page, lost: value.clicks - (now.get(page)?.clicks ?? 0) }))
    .filter((entry) => entry.lost > 0)
    .sort((a, b) => b.lost - a.lost)
    .slice(0, TOP)
    .map((entry) => `- ${oneLine(entry.page)}: ${entry.lost} fewer clicks`);
  const before = previousWindow(window.start, window.end);
  return [
    `Google Search Console for ${oneLine(site)}. Query and page rows returned by Google, so hidden queries are not counted.`,
    `${window.start} to ${window.end}: ${sum(current)}.`,
    `${before.start} to ${before.end}: ${sum(previous)}.`,
    "Top queries:", ...top("query"),
    "Top pages:", ...top("page"),
    ...(drops.length ? ["Pages that lost clicks:", ...drops] : []),
  ].join("\n");
}

/** Never throws: a failed sync must not undo a working connection. */
export async function syncSearchConsole(workspaceId: string, userId: string, deps: SyncDeps = {}): Promise<SyncResult> {
  try {
    const now = deps.now?.() ?? new Date();
    const gsc = deps.gsc ?? getGscService();
    const end = day(now.getTime() - DATA_LAG_DAYS * DAY_MS);
    const current = { start: day(now.getTime() - (DATA_LAG_DAYS + WINDOW_DAYS - 1) * DAY_MS), end };

    let site = "";
    const fetchWindow = async (window: { start: string; end: string }) => {
      const result = await gsc.performance(workspaceId, userId, {
        startDate: window.start, endDate: window.end, dimensions: ["query", "page"],
      }, { rowLimit: SYNC_ROW_LIMIT });
      site = result.siteUrl;
      return result.rows.flatMap((row): SnapshotRow[] => {
        const [query, page] = row.keys;
        return query && page ? [{
          workspaceId, siteUrl: result.siteUrl, query, page, dayStart: window.start, dayEnd: window.end,
          clicks: Math.round(row.clicks), impressions: Math.round(row.impressions), position: row.position, ctr: row.ctr,
        }] : [];
      });
    };
    const latest = await fetchWindow(current);
    const earlier = await fetchWindow(previousWindow(current.start, current.end));
    const rows = [...latest, ...earlier];

    let snapshotsSaved = true;
    try {
      await (deps.snapshots ?? saveSnapshots)(rows);
    } catch (error) {
      snapshotsSaved = false;
      console.error("[gsc] snapshots not saved", error instanceof Error ? error.name : "UnknownError");
    }
    await (deps.ingest ?? ingestEvidence)(workspaceId, [{
      source: "search_console",
      externalId: "summary",
      title: "Search Console summary",
      body: summarise(site, latest, earlier, current),
      expiresAt: new Date(now.getTime() + SUMMARY_TTL_DAYS * DAY_MS).toISOString(),
    }]);
    return { ok: true, rows: rows.length, snapshotsSaved };
  } catch (error) {
    console.error("[gsc] sync failed", error instanceof Error ? error.name : "UnknownError");
    return { ok: false };
  }
}

const selectedSite = async (workspaceId: string, userId: string) =>
  (await getGscConnectionStore().get(workspaceId, userId))?.selectedSiteUrl ?? null;

async function newestSnapshotDay(workspaceId: string, siteUrl: string): Promise<string | null> {
  if (memoryBackend()) {
    return memorySnapshots.filter((row) => row.workspaceId === workspaceId && row.siteUrl === siteUrl)
      .map((row) => row.dayEnd).sort().at(-1) ?? null;
  }
  const [row] = await getDb().select({ day: max(gscQuerySnapshots.dayEnd) }).from(gscQuerySnapshots)
    .where(and(eq(gscQuerySnapshots.workspaceId, workspaceId), eq(gscQuerySnapshots.siteUrl, siteUrl)));
  return row?.day ?? null;
}

/**
 * Brings the chosen property's numbers up to date before they are read, when
 * none are stored or they are a week old. Run on demand, so the
 * Google token key stays in the app and no schedule needs it. Never throws: the
 * report still shows the older numbers with their date.
 */
export async function refreshSearchConsole(
  workspaceId: string,
  userId: string,
  deps: {
    selected?: (workspaceId: string, userId: string) => Promise<string | null>;
    newest?: (workspaceId: string, siteUrl: string) => Promise<string | null>;
    sync?: typeof syncSearchConsole; now?: () => Date;
  } = {},
): Promise<void> {
  try {
    const site = await (deps.selected ?? selectedSite)(workspaceId, userId);
    if (!site) return;
    const newest = await (deps.newest ?? newestSnapshotDay)(workspaceId, site);
    const behind = newest ? (deps.now?.() ?? new Date()).getTime() - DATA_LAG_DAYS * DAY_MS - Date.parse(newest) : Infinity;
    if (behind >= STALE_DAYS * DAY_MS) await (deps.sync ?? syncSearchConsole)(workspaceId, userId);
  } catch (error) {
    console.error("[gsc] refresh failed", error instanceof Error ? error.name : "UnknownError");
  }
}
