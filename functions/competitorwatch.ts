import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import { createNeonBudgetStore } from "@/lib/experiments/budget-store";
import { withBudget } from "@/lib/experiments/budget";
import { WATCH_URLS } from "@/lib/experiments/competitors";
import { diffLines, readPage, sha256 } from "@/lib/experiments/page-diff";
import { createTregClient, INTERNAL_CUSTOMER, type TregCall } from "@/lib/treg/client";
import type { BudgetStore } from "@/lib/experiments/types";
import { scheduled } from "./schedule";

/**
 * Weekly watch of public vendor pricing and changelog pages. Free treg routes
 * only. At most 24 pages x 2 tries x 30 s over 4 workers is about six minutes,
 * well inside the 15 minute function limit.
 */
const CONCURRENCY = 4;
const ROUTES = [
  { endpoint: "crawl4ai.web.scrape", body: (url: string) => ({ url }) },
  { endpoint: "firecrawl.web.scrape", body: (url: string) => ({ url, formats: ["markdown"] }) },
];

export default scheduled("competitor-watch", async ({ scheduledAt }) => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing competitor watch configuration");
  }
  const report = {
    checked: 0, changed: 0, unchanged: 0, firstSeen: 0, failed: 0, skipped: 0,
    changedUrls: [] as string[], addedLines: 0, removedLines: 0,
  };
  const token = process.env.TREG_TOKEN?.trim();
  if (!token) return { ok: true, status: "no_data", ...report };

  const sql = neon(url);
  const store = createNeonBudgetStore(sql, workspace);
  const treg = createTregClient({ token });
  const day = scheduledAt.slice(0, 10);
  const queue = [...WATCH_URLS];
  let outOfBudget = false;

  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let page = queue.shift(); page !== undefined; page = queue.shift()) {
      if (outOfBudget) {
        report.skipped += 1;
        continue;
      }
      try {
        const fetched = await fetchPage(treg, store, day, page);
        if (fetched.budgetDenied) outOfBudget = true;
        if (!fetched.attempted) {
          report.skipped += 1;
          continue;
        }
        report.checked += 1;
        if (fetched.content === null) report.failed += 1;
        else await record(sql, workspace, page, fetched.content, report);
      } catch {
        report.checked += 1;
        report.failed += 1;
      }
    }
  }));
  return { ok: report.checked === 0 || report.failed < report.checked, status: "done", ...report };
});

async function fetchPage(treg: TregCall, store: BudgetStore, day: string, page: string) {
  let attempted = false;
  for (const { endpoint, body } of ROUTES) {
    const result = await withBudget(store, day, [{ provider: "treg_free", units: 1 }], async (meter) => {
      meter.spend("treg_free", 1);
      try {
        const { data } = await treg({
          endpoint,
          body: body(page),
          maxCostUsd: 0.001,
          customer: INTERNAL_CUSTOMER,
          feature: "competitor_watch",
          idempotencyKey: `competitor-watch:${day}:${sha256(page).slice(0, 16)}:${endpoint}`,
        });
        return readPage(data);
      } catch {
        return null;
      }
    });
    if (result.status === "skipped_budget") return { attempted, budgetDenied: true, content: null };
    attempted = true;
    if (result.value !== null) return { attempted, budgetDenied: false, content: result.value };
  }
  return { attempted, budgetDenied: false, content: null };
}

async function record(
  sql: NeonQueryFunction<false, false>,
  workspace: string,
  page: string,
  content: string,
  report: { changed: number; unchanged: number; firstSeen: number; changedUrls: string[]; addedLines: number; removedLines: number },
) {
  const [last] = await sql`
    select content_sha256 as sha, content
      from competitor_snapshots
     where workspace_id = ${workspace}::uuid and url = ${page}
     order by fetched_at desc
     limit 1
  `;
  const hash = sha256(content);
  if (last?.sha === hash) {
    report.unchanged += 1;
    return;
  }
  // The guard and the one-per-day index keep an overlapping redelivery from counting the same change twice.
  const inserted = await sql`
    insert into competitor_snapshots (workspace_id, url, content_sha256, content)
    select ${workspace}::uuid, ${page}, ${hash}, ${content}
     where ${hash} is distinct from (
       select content_sha256 from competitor_snapshots
        where workspace_id = ${workspace}::uuid and url = ${page}
        order by fetched_at desc
        limit 1)
    on conflict do nothing
    returning id
  `;
  if (!inserted.length) {
    report.unchanged += 1;
    return;
  }
  if (!last) {
    report.firstSeen += 1;
    return;
  }
  const diff = diffLines(last.content as string, content);
  report.changed += 1;
  report.changedUrls.push(page);
  report.addedLines += diff.added;
  report.removedLines += diff.removed;
}
