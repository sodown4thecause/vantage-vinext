#!/usr/bin/env tsx
/**
 * Reads the result blocks Aside routines leave in their MEMORY.md files and
 * queues them in routine_inbox. Read-only on the Aside folder. Those files are
 * private: only slug, day, status and reject reasons are ever printed.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { neon } from "@neondatabase/serverless";
import {
  extractRoutineResults,
  payloadSha256,
  type RoutineResult,
} from "../../lib/experiments/routine-results";

const MAX_FILE_BYTES = 1024 * 1024;

export type InboxRow = {
  workspaceId: string;
  routine: string;
  runAt: string;
  payload: RoutineResult;
  sha256: string;
};
export type InboxStore = { insert(row: InboxRow): Promise<boolean> };

type Kind = { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean };
export type CollectorDeps = {
  home: string;
  fs: {
    readdir(path: string): Promise<(Kind & { name: string })[]>;
    lstat(path: string): Promise<Kind & { size: number }>;
    readFile(path: string): Promise<string>;
  };
  now: Date;
  print: (line: string) => void;
  env: Record<string, string | undefined>;
  connect: (url: string) => InboxStore;
};

export function createInboxStore(url: string): InboxStore {
  const sql = neon(url);
  return {
    async insert(row) {
      const rows = await sql`
        insert into routine_inbox (workspace_id, routine, run_at, payload, payload_sha256)
        values (${row.workspaceId}::uuid, ${row.routine}, ${row.runAt}::timestamptz,
                ${JSON.stringify(row.payload)}::jsonb, ${row.sha256})
        on conflict (workspace_id, payload_sha256) do nothing
        returning id
      `;
      return rows.length === 1;
    },
  };
}

/** Only a missing path is an empty run. Anything else (permissions, I/O) must fail loudly. */
function missing(error: unknown): boolean {
  const { code } = (error ?? {}) as { code?: string };
  return code === "ENOENT" || code === "ENOTDIR";
}

async function isRealDirectory(fs: CollectorDeps["fs"], path: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(path);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/** Real subdirectories only; a missing directory has none. */
async function subdirectories(fs: CollectorDeps["fs"], path: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(path);
    return entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (!missing(error)) throw error;
    return [];
  }
}

async function readRoutine(fs: CollectorDeps["fs"], path: string): Promise<string> {
  try {
    const stat = await fs.lstat(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) return "";
    return await fs.readFile(path);
  } catch (error) {
    if (!missing(error)) throw error;
    return "";
  }
}

export async function collectRoutines(args: string[], deps: CollectorDeps): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string", multiple: true },
      "since-hours": { type: "string", default: "48" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const hours = Number(values["since-hours"]);
  if (!Number.isFinite(hours) || hours <= 0) throw new Error("Invalid since-hours");

  let store: InboxStore | null = null;
  const workspaceId = deps.env.CLIENT_ZERO_WORKSPACE_ID ?? "";
  if (!values["dry-run"]) {
    const url = deps.env.DATABASE_URL;
    if (!url || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspaceId)) {
      throw new Error("Missing DATABASE_URL or CLIENT_ZERO_WORKSPACE_ID");
    }
    store = deps.connect(url);
  }

  let dirs = values.dir;
  if (!dirs) {
    const root = join(deps.home, ".aside");
    const accounts = join(root, "u");
    dirs = [];
    if ((await isRealDirectory(deps.fs, root)) && (await isRealDirectory(deps.fs, accounts))) {
      for (const account of await subdirectories(deps.fs, accounts)) {
        const memory = join(accounts, account, "memory");
        const routines = join(memory, "routines");
        if ((await isRealDirectory(deps.fs, memory)) && (await isRealDirectory(deps.fs, routines))) dirs.push(routines);
      }
    }
    // Another account's results are private and belong to no Vantage workspace.
    if (dirs.length > 1) throw new Error("More than one Aside account: name its routines folder with --dir");
  }

  const since = deps.now.getTime() - hours * 3_600_000;
  for (const dir of dirs) {
    for (const id of await subdirectories(deps.fs, dir)) {
      const text = await readRoutine(deps.fs, join(dir, id, "MEMORY.md"));
      for (const entry of extractRoutineResults(text)) {
        if (!entry.ok) {
          deps.print(`rejected ${entry.reason}`);
          continue;
        }
        const { value } = entry;
        const at = new Date(value.runAt);
        if (at.getTime() < since) continue;
        await store?.insert({
          workspaceId,
          routine: value.routine,
          runAt: value.runAt,
          payload: value,
          sha256: payloadSha256(value),
        });
        deps.print(`${value.routine} ${at.toISOString().slice(0, 10)} ${value.status}`);
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  collectRoutines(process.argv.slice(2), {
    home: homedir(),
    fs: {
      readdir: (path) => readdir(path, { withFileTypes: true }),
      lstat,
      readFile: (path) => readFile(path, "utf8"),
    },
    now: new Date(),
    print: (line) => console.log(line),
    env: process.env,
    connect: createInboxStore,
  }).catch(() => {
    // Errors can name private paths or carry driver text.
    console.error("routines:collect failed (check arguments, DATABASE_URL, CLIENT_ZERO_WORKSPACE_ID; with more than one Aside account, pass --dir)");
    process.exit(1);
  });
}
