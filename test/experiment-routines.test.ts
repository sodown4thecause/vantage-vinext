import { describe, expect, it } from "vitest";
import {
  extractRoutineResults,
  payloadSha256,
  type RoutineResult,
} from "../lib/experiments/routine-results";
import { ROUTINE_COUNTS } from "../lib/experiments/routine-results";
import type { RoutineSlug } from "../lib/experiments/types";
import { collectRoutines, type CollectorDeps } from "../scripts/experiments/collect-routines";

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";

const counts = (routine: RoutineSlug, some: Record<string, number> = {}) =>
  ({ ...Object.fromEntries(ROUTINE_COUNTS[routine].map((name) => [name, 0])), ...some });

const result: RoutineResult = {
  schema: "vantage-routine-result/1",
  routine: "problem-radar",
  runAt: "2026-12-30T08:00:00Z",
  status: "done",
  n: 40,
  baseline: 0.2,
  variant: 0.3,
  criticalRegressions: 0,
  counts: counts("problem-radar", { shown: 40, dropped: 12 }),
  evidenceUrls: ["https://example.invalid/private-evidence"],
  note: "PRIVATE-NOTE",
};

const blindReply: RoutineResult = { ...result, routine: "blind-reply", counts: counts("blind-reply", { pairs: 5 }), candidate: "2027-01-04" };

const block = (value: unknown) =>
  "```json\n" + (typeof value === "string" ? value : JSON.stringify(value, null, 2)) + "\n```\n";

describe("extractRoutineResults", () => {
  it("returns every marked block and ignores other text and blocks", () => {
    const text = [
      "# SECRET HEADING",
      block(result),
      block({ unrelated: true }),
      block(blindReply).replace(/\n/g, "\r\n"),
    ].join("\nprose\n");
    expect(extractRoutineResults(text)).toEqual([
      { ok: true, value: result },
      { ok: true, value: blindReply },
    ]);
  });

  it("gives a reason code for each bad block", () => {
    const bad = [
      '{"schema":"vantage-routine-result/1",',
      { ...result, extra: 1 },
      { ...result, verdict: "win" },
      { ...result, routine: "other" },
      { ...result, evidenceUrls: ["http://example.invalid"] },
      { ...result, counts: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, i])) },
      { ...result, counts: { "@some handle": 1 } },
      { ...result, note: "x".repeat(501) },
      { ...result, n: -1 },
      { ...result, note: "x".repeat(17_000) },
    ];
    const reasons = extractRoutineResults(bad.map(block).join("\n")).map((entry) =>
      entry.ok ? "ok" : entry.reason,
    );
    expect(reasons).toEqual(["invalid_json", ...Array(8).fill("invalid_payload"), "too_large"]);
  });

  it("accepts only the count names documented for that routine", () => {
    const reason = (value: unknown) => extractRoutineResults(block(value)).map((entry) => entry.ok);
    for (const extra of [{ spez: 2 }, { evidence: 1 }, { items: 1 }, { candidateWins: 1 }]) {
      expect(reason({ ...result, counts: { ...result.counts, ...extra } })).toEqual([false]);
    }
    expect(reason({ ...result, counts: { ...result.counts, reddit: 2 } })).toEqual([true]);
  });

  it("needs every count, as whole numbers, and shares between 0 and 1", () => {
    const ok = (value: unknown) => extractRoutineResults(block(value))[0]!.ok;
    const { shown: _shown, ...missing } = result.counts;
    expect(ok({ ...result, counts: missing })).toBe(false);
    for (const shown of [-1, 1.5, 2_000_000_000]) expect(ok({ ...result, counts: { ...result.counts, shown } })).toBe(false);
    for (const share of [-0.1, 1.1, 100]) {
      expect(ok({ ...result, variant: share })).toBe(false);
      expect(ok({ ...result, baseline: share })).toBe(false);
    }
    expect(ok({ ...result, baseline: 0, variant: 1 })).toBe(true);
  });

  it("needs a candidate date from the one routine that tests a change, and from no other", () => {
    const ok = (value: unknown) => extractRoutineResults(block(value))[0]!.ok;
    expect(ok(blindReply)).toBe(true);
    expect(ok({ ...blindReply, candidate: undefined })).toBe(false);
    expect(ok({ ...blindReply, candidate: "some_handle" })).toBe(false);
    expect(ok({ ...blindReply, candidate: undefined, status: "no_data" })).toBe(true);
    expect(ok({ ...result, candidate: "2027-01-04" })).toBe(false);
  });

  it("is not derailed by an unclosed fence", () => {
    expect(extractRoutineResults("```json\n{ half\n" + block(result))).toEqual([
      { ok: true, value: result },
    ]);
  });

  it("hashes the same value the same way whatever the key order", () => {
    const reordered = Object.fromEntries(Object.entries(result).reverse());
    expect(payloadSha256(reordered)).toBe(payloadSha256(result));
    expect(payloadSha256({ ...result, n: 41 })).not.toBe(payloadSha256(result));
    expect(payloadSha256(result)).toMatch(/^[a-f\d]{64}$/);
  });
});

type Node = { dir?: Record<string, Node>; file?: string; link?: boolean; size?: number };

function fakeFs(root: Record<string, Node>) {
  const read: string[] = [];
  const find = (path: string): Node => {
    let node: Node = { dir: root };
    for (const part of path.split(/[\\/]/).filter(Boolean)) {
      const next = node.dir?.[part];
      if (!next) throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
      node = next;
    }
    return node;
  };
  const stat = (node: Node) => ({
    size: node.size ?? node.file?.length ?? 0,
    isFile: () => !node.link && node.file !== undefined,
    isDirectory: () => !node.link && node.dir !== undefined,
    isSymbolicLink: () => node.link === true,
  });
  return {
    read,
    fs: {
      readdir: async (path: string) =>
        Object.entries(find(path).dir ?? {}).map(([name, node]) => ({ name, ...stat(node) })),
      lstat: async (path: string) => stat(find(path)),
      readFile: async (path: string) => {
        read.push(path.replace(/\\/g, "/"));
        return find(path).file ?? "";
      },
    },
  };
}

const routineDir = (text: string, extra: Partial<Node> = {}): Node => ({
  dir: { "MEMORY.md": { file: "SECRET PROSE\n" + text, ...extra } },
});

function setup(routines: Record<string, Node>) {
  const lines: string[] = [];
  const rows: Record<string, unknown>[] = [];
  const files = fakeFs({
    home: { dir: { ".aside": { dir: { u: { dir: {
      acct: { dir: { memory: { dir: { routines: { dir: routines } } } } },
      linked: { link: true },
    } } } } } },
    other: { dir: { r9: routineDir(block({ ...result, routine: "founder-review", counts: counts("founder-review", { shown: 5 }) })) } },
  });
  const deps: CollectorDeps = {
    home: "/home",
    fs: files.fs,
    now: new Date("2026-12-30T12:00:00Z"),
    print: (line) => lines.push(line),
    env: { CLIENT_ZERO_WORKSPACE_ID: workspace, DATABASE_URL: "postgres://fake.invalid/x" },
    connect: () => ({
      insert: async (row) => {
        rows.push(row);
        return true;
      },
    }),
  };
  return { deps, lines, rows, files };
}

describe("collect-routines", () => {
  it("inserts recent valid blocks and prints only slug, day, status and reasons", async () => {
    const old = { ...blindReply, runAt: "2026-12-20T08:00:00Z" };
    const { deps, lines, rows } = setup({
      r1: routineDir(block(result) + block(old) + block({ ...result, extra: "LEAK" })),
    });
    await collectRoutines([], deps);
    expect(rows).toEqual([
      {
        workspaceId: workspace,
        routine: "problem-radar",
        runAt: result.runAt,
        payload: result,
        sha256: payloadSha256(result),
      },
    ]);
    expect(lines).toEqual(["problem-radar 2026-12-30 done", "rejected invalid_payload"]);
  });

  it("honours --since-hours and repeatable --dir", async () => {
    const old = { ...result, runAt: "2026-12-20T08:00:00Z" };
    const tooOld = { ...result, n: 41, runAt: "2026-12-10T08:00:00Z" };
    const { deps, rows } = setup({ r1: routineDir(block(old) + block(tooOld)) });
    await collectRoutines(
      ["--since-hours", "300", "--dir", "/other", "--dir", "/home/.aside/u/acct/memory/routines"],
      deps,
    );
    expect(rows.map((row) => [row.routine, row.runAt])).toEqual([
      ["founder-review", result.runAt], ["problem-radar", old.runAt],
    ]);
  });

  it("never connects on --dry-run and needs no configuration", async () => {
    const { deps, lines } = setup({ r1: routineDir(block(result)) });
    deps.env = {};
    deps.connect = () => {
      throw new Error("connected");
    };
    await collectRoutines(["--dry-run"], deps);
    expect(lines).toEqual(["problem-radar 2026-12-30 done"]);
  });

  it("skips symlinks and files over 1 MB without reading them", async () => {
    const { deps, rows, files } = setup({
      big: routineDir(block(result), { size: 1024 * 1024 + 1 }),
      linkfile: routineDir(block(result), { link: true }),
      linkdir: { link: true },
      empty: { dir: {} },
      loose: { file: "x" },
    });
    await collectRoutines([], deps);
    expect(files.read).toEqual([]);
    expect(rows).toEqual([]);
  });

  it("does not follow a linked memory or routines folder", async () => {
    for (const memory of [
      { dir: { routines: { dir: { r1: routineDir(block(result)) } } }, link: true },
      { dir: { routines: { dir: { r1: routineDir(block(result)) }, link: true } } },
    ]) {
      const { deps, rows } = setup({});
      const files = fakeFs({ home: { dir: { ".aside": { dir: { u: { dir: { acct: { dir: { memory } } } } } } } } });
      await collectRoutines([], { ...deps, fs: files.fs });
      expect(files.read).toEqual([]);
      expect(rows).toEqual([]);
    }
  });

  it("refuses to guess between two Aside accounts", async () => {
    const { deps, rows } = setup({});
    const account = (text: string): Node => ({ dir: { memory: { dir: { routines: { dir: { r1: routineDir(text) } } } } } });
    const files = fakeFs({ home: { dir: { ".aside": { dir: { u: { dir: { a: account(block(result)), b: account(block(blindReply)) } } } } } } });
    await expect(collectRoutines([], { ...deps, fs: files.fs })).rejects.toThrow("--dir");
    expect(files.read).toEqual([]);
    await collectRoutines(["--dir", "/home/.aside/u/a/memory/routines"], { ...deps, fs: files.fs });
    expect(rows).toHaveLength(1);
  });

  it("fails on a file error that is not a missing file", async () => {
    for (const call of ["readdir", "lstat", "readFile"] as const) {
      const { deps } = setup({ r1: routineDir(block(result)) });
      const denied = async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); };
      await expect(collectRoutines([], { ...deps, fs: { ...deps.fs, [call]: denied } }), call).rejects.toThrow("denied");
    }
  });

  it("refuses to write without a valid workspace and database", async () => {
    const { deps, files } = setup({ r1: routineDir(block(result)) });
    for (const env of [{}, { ...deps.env, CLIENT_ZERO_WORKSPACE_ID: "nope" }]) {
      deps.env = env;
      await expect(collectRoutines([], deps)).rejects.toThrow("Missing");
    }
    await expect(collectRoutines(["--since-hours", "-1"], deps)).rejects.toThrow("since-hours");
    await expect(collectRoutines(["--nope"], deps)).rejects.toThrow();
    expect(files.read).toEqual([]);
  });
});
