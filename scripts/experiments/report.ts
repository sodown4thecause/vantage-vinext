#!/usr/bin/env tsx
/** Prints a stored daily report as markdown, or renders one from a file. */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { neon } from "@neondatabase/serverless";
import { dailyReportSchema, renderMarkdown } from "../../lib/experiments/report";

export type ReportDeps = {
  env: Record<string, string | undefined>;
  print: (text: string) => void;
  readFile: (path: string) => Promise<string>;
  load: (url: string, workspaceId: string, day: string) => Promise<unknown>;
};

export async function loadStoredReport(url: string, workspaceId: string, day: string) {
  const sql = neon(url);
  const rows = await sql`
    select report from experiment_reports
     where workspace_id = ${workspaceId}::uuid and day = ${day}::date
  `;
  return rows[0]?.report ?? null;
}

export async function runReport(args: string[], deps: ReportDeps): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { day: { type: "string" }, offline: { type: "string" } },
  });
  let stored: unknown;
  if (values.offline) {
    stored = JSON.parse(await deps.readFile(values.offline));
  } else {
    const day = values.day ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Pass --day YYYY-MM-DD");
    const url = deps.env.DATABASE_URL;
    const workspace = deps.env.CLIENT_ZERO_WORKSPACE_ID ?? "";
    if (!url || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
      throw new Error("Missing DATABASE_URL or CLIENT_ZERO_WORKSPACE_ID");
    }
    stored = await deps.load(url, workspace, day);
    if (!stored) throw new Error("No report for that day");
  }
  deps.print(renderMarkdown(dailyReportSchema.parse(stored)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runReport(process.argv.slice(2), {
    env: process.env,
    print: (text) => console.log(text),
    readFile: (path) => readFile(path, "utf8"),
    load: loadStoredReport,
  }).catch(() => {
    console.error("experiments:report failed (check --day or --offline and the configuration)");
    process.exit(1);
  });
}
