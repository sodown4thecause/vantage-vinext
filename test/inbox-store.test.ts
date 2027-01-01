import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { getDb } from "@/lib/db/client";
import { workspaces } from "@/lib/db/schema";
import { decodeCursor, encodeCursor, inboxQuerySchema } from "@/lib/inbox/items";
import { listInbox } from "@/lib/inbox/store";
import type { QueueItem } from "@/lib/jobs/queue";
import { claimScanRun, enqueueScanRun, finishScanRun } from "@/lib/jobs/scan";
import { saveDecision } from "@/lib/threads/decisions";
import { describeWithDb } from "./helpers/db";

const WS = "11111111-1111-4111-8111-111111111111";
const RUN = "22222222-2222-4222-8222-222222222222";
const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;

const row = (n: number, extra: Record<string, unknown> = {}) => ({
  thread_id: id(n), run_id: RUN, url: `https://x.com/dev/status/${n}`, title: `post ${n}`, source: "anyapi",
  excerpt: "How do I debug this?", mocked: false, posted_at: "2026-12-30 10:00:00+00", rank: n, score: 0.5,
  reason: "fit: because", intent: "help", pick_window: "live", action: null, skip_reason: null, reply_text: null,
  sort_key: "2026-12-30 10:00:00+00", ...extra,
});

function fakeRunner(rows: Record<string, unknown>[], counts: Record<string, unknown>[] = []) {
  const seen: Array<{ sql: string; params: unknown[] }> = [];
  const run = async (statement: SQL) => {
    const query = new PgDialect().sqlToQuery(statement);
    seen.push(query);
    return query.sql.includes("group by") ? counts : rows;
  };
  return { seen, run };
}

const query = (extra: Record<string, unknown> = {}) => inboxQuerySchema.parse({ workspaceId: WS, ...extra });

describe("inbox query", () => {
  it("scopes every table to the workspace and never reads the gate verdict", async () => {
    const fake = fakeRunner([row(1)]);
    await listInbox(WS, query(), fake.run);
    expect(fake.seen).toHaveLength(2);
    for (const { sql, params } of fake.seen) {
      expect(sql).not.toMatch(/gate_/);
      expect(sql).toMatch(/p\.workspace_id = \$\d+/);
      expect(sql).toMatch(/t\.workspace_id = \$\d+/);
      expect(sql).toContain("d.workspace_id = t.workspace_id");
      expect(params.filter(p => p === WS)).toHaveLength(2);
    }
  });

  it("takes the workspace from the caller, not from the parsed query", async () => {
    const fake = fakeRunner([]);
    await listInbox(WS, query({ workspaceId: id(9) }), fake.run);
    expect(fake.seen[0]!.params).not.toContain(id(9));
  });

  it("returns one page with a cursor only when there is more", async () => {
    const more = await listInbox(WS, query({ limit: "2" }), fakeRunner([row(1), row(2), row(3)]).run);
    expect(more.items.map(item => item.threadId)).toEqual([id(1), id(2)]);
    expect(decodeCursor(more.nextCursor!, "newest")).toEqual({ key: "2026-12-30 10:00:00+00", threadId: id(2) });

    const last = await listInbox(WS, query({ limit: "2" }), fakeRunner([row(1), row(2)]).run);
    expect(last.nextCursor).toBeNull();
  });

  it("can look up one link and leave out old posts", async () => {
    const fake = fakeRunner([]);
    await listInbox(WS, query({ status: "all" }), fake.run, { url: "https://x.com/dev/status/1", postedAfter: "2026-12-24T12:00:00.000Z" });
    const page = fake.seen.find(q => !q.sql.includes("group by"))!;
    expect(page.sql).toMatch(/ url in \(\$\d+/);
    expect(page.sql).toMatch(/posted_at >= \$\d+::timestamptz/);
    expect(page.params).toContain("https://x.com/dev/status/1");
  });

  it("can look up one thread by id", async () => {
    const fake = fakeRunner([]);
    await listInbox(WS, query({ status: "all" }), fake.run, { threadId: id(4) });
    const page = fake.seen.find(q => !q.sql.includes("group by"))!;
    expect(page.sql).toMatch(/thread_id = \$\d+::uuid/);
    expect(page.sql).toMatch(/t\.workspace_id = \$\d+/);
  });

  it("uses a keyset predicate for the next page", async () => {
    const fake = fakeRunner([]);
    await listInbox(WS, query({ cursor: encodeCursor("best", "0.5", id(2)), sort: "best" }), fake.run);
    const page = fake.seen.find(q => !q.sql.includes("group by"))!;
    expect(page.sql).toMatch(/\(score, thread_id\) < \(\$\d+::real, \$\d+::uuid\)/);
    expect(page.sql).toContain("order by score desc, thread_id desc");
    expect(page.sql).not.toContain("offset");
  });

  it("rejects cursors that are forged or from the other sort", async () => {
    expect(decodeCursor("nonsense", "newest")).toBeNull();
    expect(decodeCursor(encodeCursor("best", "0.5", id(1)), "newest")).toBeNull();
    expect(decodeCursor(encodeCursor("newest", "1'; drop table threads;--", id(1)), "newest")).toBeNull();
    await expect(listInbox(WS, query({ cursor: "bad" }), fakeRunner([]).run)).rejects.toThrow("invalid_cursor");
  });

  it("filters by status and platform, and counts per platform", async () => {
    const fake = fakeRunner([], [{ platform: "x", count: 3 }, { platform: "github", count: "2" }]);
    const page = await listInbox(WS, query({ status: "skipped", platform: "github" }), fake.run);
    expect(page.counts).toMatchObject({ x: 3, github: 2, reddit: 0, linkedin: 0 });
    const [list, counts] = [fake.seen.find(q => !q.sql.includes("group by"))!, fake.seen.find(q => q.sql.includes("group by"))!];
    expect(list.sql).toContain("action in ('skip', 'not_for_me')");
    expect(list.params).toContain("github");
    // Chip counts ignore the chosen platform.
    expect(counts.sql).not.toMatch(/where[^)]*platform = /);
    expect(counts.sql).toContain("action in ('skip', 'not_for_me')");
  });

  it("maps stored fields only, labels samples and keeps unsafe links out", async () => {
    const page = await listInbox(WS, query(), fakeRunner([
      row(1, { mocked: true, gate_decision: "skip", likes: 40, author: "someone" }),
      row(2, { url: "javascript:alert(1)" }),
    ]).run);
    const [sample, unsafe] = page.items;
    expect(sample!.sample).toBe(true);
    expect(sample!.postedAt).toBe("2026-12-30T10:00:00.000Z");
    expect(JSON.stringify(page)).not.toMatch(/gate|likes|someone|votes|verified/i);
    expect(unsafe!.url).toBeNull();
    expect(unsafe!.sample).toBe(false);
    expect(JSON.stringify(unsafe!.spec)).not.toContain("javascript:");
  });
});

const created: string[] = [];
afterAll(async () => {
  if (created.length) await getDb().delete(workspaces).where(inArray(workspaces.id, created));
});

async function workspace(): Promise<string> {
  const [made] = await getDb().insert(workspaces)
    .values({ name: "inbox", slug: `inbox-${crypto.randomUUID().slice(0, 8)}` })
    .returning({ id: workspaces.id });
  created.push(made!.id);
  return made!.id;
}

const item = (url: string, day: number, overall: number): QueueItem => ({
  url, title: url, postedAt: `2026-12-${day}T10:00:00.000Z`, window: "live", intent: "help",
  score: {
    signals: Object.fromEntries(["fit", "intent", "evidence", "momentum", "timing"]
      .map(name => [name, { score: overall, rationale: "because" }])) as QueueItem["score"]["signals"],
    overall, draftable: true, scorerVersion: "five-signals/1.0.0",
  },
  provider: "anyapi", mocked: false, excerpt: "body",
});

async function scan(workspaceId: string, queue: QueueItem[]) {
  const run = await enqueueScanRun(workspaceId, "scheduled");
  await claimScanRun(run.id);
  await finishScanRun(run.id, {
    status: "done", read: queue.length, relevant: queue.length, picked: queue.length, costUsd: "0", capped: false,
    detail: { queue, isolated: [], failures: [] },
  });
}

// Real SQL semantics; skips without TEST_DATABASE_URL.
describeWithDb("inbox across scans", () => {
  it("pages every scan's threads, privately, by platform and status", async () => {
    const mine = await workspace();
    const reddit = "https://www.reddit.com/comments/inbox1/";
    const x = "https://x.com/dev/status/5";
    const lookalike = "https://evil-reddit.com/comments/inbox2/";
    await scan(mine, [item(reddit, 20, 0.9), item(x, 22, 0.2)]);
    await scan(mine, [item(lookalike, 21, 0.5), item(x, 22, 0.4)]);

    const first = await listInbox(mine, inboxQuerySchema.parse({ workspaceId: mine, limit: "2" }));
    const second = await listInbox(mine, inboxQuerySchema.parse({ workspaceId: mine, limit: "2", cursor: first.nextCursor! }));
    expect([...first.items, ...second.items].map(i => i.url)).toEqual([x, lookalike, reddit]);
    expect(second.nextCursor).toBeNull();
    expect(first.items[0]!.score).toBeCloseTo(0.4);
    expect(first.counts).toMatchObject({ reddit: 1, x: 1, other: 1 });

    const best = await listInbox(mine, inboxQuerySchema.parse({ workspaceId: mine, sort: "best", limit: "1" }));
    const rest = await listInbox(mine, inboxQuerySchema.parse({ workspaceId: mine, sort: "best", cursor: best.nextCursor! }));
    expect([...best.items, ...rest.items].map(i => i.url)).toEqual([reddit, lookalike, x]);

    const target = first.items[0]!;
    await saveDecision(mine, { workspaceId: mine, threadId: target.threadId, runId: target.runId, action: "skip", skipReason: "already-answered" });
    const skipped = await listInbox(mine, inboxQuerySchema.parse({ workspaceId: mine, status: "skipped" }));
    expect(skipped.items.map(i => [i.url, i.skipReason])).toEqual([[x, "already-answered"]]);
    const fresh = await listInbox(mine, inboxQuerySchema.parse({ workspaceId: mine, status: "new", platform: "reddit" }));
    expect(fresh.items.map(i => i.url)).toEqual([reddit]);

    const other = await workspace();
    const theirs = await listInbox(other, inboxQuerySchema.parse({ workspaceId: other }));
    expect(theirs.items).toEqual([]);
    expect(Object.values(theirs.counts).every(n => n === 0)).toBe(true);
  }, 30_000);
});

describe("pasted links", () => {
  it("finds a Reddit thread by any of its links", async () => {
    const fake = fakeRunner([]);
    await listInbox(WS, query({ status: "all" }), fake.run, { url: "https://old.reddit.com/r/SaaS/comments/AbC1/how_to/?utm_source=share" });
    expect(fake.seen.find(q => !q.sql.includes("group by"))!.params).toContain("https://www.reddit.com/comments/abc1/");
  });
});
