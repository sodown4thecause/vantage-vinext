import { readFileSync } from "node:fs";
import { getTableColumns } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FollowUpCheck, FollowUpReply, FollowUpWatch } from "@/lib/followup/types";
import { DEV_WORKSPACE_ID } from "@/lib/workspace/access";

const OTHER = "00000000-0000-4000-8000-000000000002";
const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", () => ({ getSessionUser: session }));
const POSTED_AT = "2026-12-01T00:00:00Z";
const EXPIRES_AT = "2026-12-08T00:00:00Z";
const NOW = Date.parse("2026-12-03T12:00:00Z");
const REPLY_URL = "https://news.ycombinator.com/item?id=105";
const THREAD_URL = "https://news.ycombinator.com/item?id=100";

function watch(overrides: Partial<FollowUpWatch> = {}): FollowUpWatch {
  return {
    id: crypto.randomUUID(),
    workspaceId: DEV_WORKSPACE_ID,
    permalink: REPLY_URL,
    threadPermalink: THREAD_URL,
    postedAt: POSTED_AT,
    expiresAt: EXPIRES_AT,
    status: "active",
    outcomes: {},
    createdAt: POSTED_AT,
    ...overrides,
  };
}

function reply(overrides: Partial<FollowUpReply> = {}): FollowUpReply {
  return {
    id: "r1",
    permalink: "https://news.ycombinator.com/item?id=200",
    threadPermalink: THREAD_URL,
    body: "Nice answer",
    authorIsOp: false,
    authorIsFounder: false,
    createdAt: "2026-12-02T00:00:00Z",
    upvotes: 0,
    ...overrides,
  };
}

beforeEach(async () => {
  vi.stubEnv("VANTAGE_BACKEND", "memory");
  (await import("@/lib/followup/store")).resetFollowUpMemoryStore();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
  session.mockReset();
});

const { evaluateFollowUpCheck, followUpExpiresAt } = await import("@/lib/followup/watcher");

it("expires a watch exactly seven days after postedAt, with zero nudges from then on", () => {
  expect(followUpExpiresAt(POSTED_AT)).toBe(new Date(EXPIRES_AT).toISOString());
  const asking = [reply({ body: "Does this work with Node 18?", authorIsOp: true })];
  expect(evaluateFollowUpCheck(watch(), asking, { now: Date.parse(EXPIRES_AT) - 1 }).nudges)
    .toHaveLength(1);
  expect(evaluateFollowUpCheck(watch(), asking, { now: Date.parse(EXPIRES_AT) }))
    .toEqual({ status: "expired", nudges: [], outcomes: [] });
  expect(evaluateFollowUpCheck(watch(), asking, { now: Date.parse(EXPIRES_AT) + 86_400_000 }))
    .toEqual({ status: "expired", nudges: [], outcomes: [] });
});

it("stops nudging once a watch is marked handled", () => {
  const handled = watch({ status: "handled", handledAt: "2026-12-02T00:00:00Z" });
  expect(evaluateFollowUpCheck(handled, [reply({ body: "Does this work with Node 18?" })], { now: NOW }))
    .toEqual({ status: "handled", nudges: [], outcomes: [] });
});

it.each([
  { body: "That fixed it, thank you!", op: true, expected: "op_confirmed_fix" },
  { body: "Works for me now.", op: true, expected: "op_confirmed_fix" },
  { body: "Can confirm, works on Ubuntu 24.04.", op: true, expected: "op_confirmed_fix" },
  { body: "The issue is resolved now.", op: true, expected: "op_confirmed_fix" },
  { body: "Thank you so much!", op: true, expected: "thank_you" },
  { body: "Thanks, this helped me too.", op: false, expected: "thank_you" },
  { body: "Does this work with Node 18?", op: false, expected: "direct_question" },
  { body: "Could you share the config? Thanks in advance!", op: true, expected: "direct_question" },
  { body: "That's wrong: the limit is 100, not 1000.", op: false, expected: "technical_correction" },
  { body: "This is outdated — the API changed in v2.", op: false, expected: "technical_correction" },
  { body: "I disagree, the default timeout is 30s.", op: false, expected: "technical_correction" },
  { body: "Thanks, but it still doesn't work on macOS.", op: true, expected: "technical_correction" },
  { body: "It works, but the import still fails on Windows.", op: true, expected: "technical_correction" },
  { body: "It doesn't work.", op: true, expected: "technical_correction" },
  { body: "Works like a charm!", op: false, expected: null },
  { body: "+1, same here on Ubuntu.", op: false, expected: null },
  { body: "Use `cond ? a : b` instead.", op: false, expected: null },
])("classifies \"$body\" (OP=$op) as $expected", ({ body, op, expected }) => {
  const check = evaluateFollowUpCheck(watch(), [reply({ body, authorIsOp: op })], { now: NOW });
  const actionable = expected !== null && expected !== "thank_you";
  const outcome = expected === "op_confirmed_fix" || expected === "thank_you" ? [expected] : [];
  expect(check.nudges.map(nudge => nudge.signal)).toEqual(actionable ? [expected] : []);
  expect(check.outcomes.map(observed => observed.signal)).toEqual(outcome);
});

it("never nudges because a thread got busy or upvoted", () => {
  const busy = Array.from({ length: 40 }, (_, index) =>
    reply({ id: `busy-${index}`, body: index % 2 ? "+1, same here" : "Interesting, bookmarked", upvotes: 120 }));
  const check = evaluateFollowUpCheck(watch(), busy, { now: NOW });
  expect(check.status).toBe("active");
  expect(check.nudges).toEqual([]);
  expect(check.outcomes).toEqual([{ signal: "upvote", permalink: REPLY_URL, upvotes: 40 * 120 }]);
  const thanked = evaluateFollowUpCheck(watch(), [...busy, reply({ body: "Thanks!" })], { now: NOW });
  expect(thanked.nudges).toEqual([]);
  expect(thanked.outcomes.map(outcome => outcome.signal)).toEqual(["thank_you", "upvote"]);
});

it("classifies only replies on the watched thread, by others, posted after the founder's reply", () => {
  const offThread = reply({
    id: "other-thread", body: "Does this work with Node 18?",
    threadPermalink: "https://news.ycombinator.com/item?id=999",
    replyToPermalink: "https://news.ycombinator.com/item?id=998",
  });
  const before = reply({ id: "before", body: "Anyone tried on Windows?", createdAt: "2026-11-30T23:59:59Z" });
  const future = reply({ id: "future", body: "Anyone tried on Windows?", createdAt: "2026-12-03T12:00:01Z" });
  const selfReply = reply({ id: "self", body: "Anyone tried on Windows?", authorIsFounder: true });
  // A direct reply to the registered reply counts even when its thread key is the reply itself,
  // and matching uses canonical permalinks (tracking params and fragments dropped).
  const direct = reply({
    id: "direct", body: "Anyone tried on Windows?",
    permalink: "https://news.ycombinator.com/item?id=300&utm_source=chat#300",
    threadPermalink: "https://news.ycombinator.com/item?id=105",
    replyToPermalink: `${REPLY_URL}#105`,
  });
  const check = evaluateFollowUpCheck(watch(), [offThread, before, future, selfReply, direct], { now: NOW });
  expect(check.nudges).toEqual([
    { signal: "direct_question", replyId: "direct", permalink: "https://news.ycombinator.com/item?id=300" },
  ]);
  expect(check.outcomes).toEqual([]);
});

it("treats a question nested under another user's reply as not directed at the founder", () => {
  const side = reply({
    body: "What Node version are you on?", replyToPermalink: "https://news.ycombinator.com/item?id=150",
  });
  expect(evaluateFollowUpCheck(watch(), [side], { now: NOW }).nudges).toEqual([]);
  const toRoot = reply({ body: "What about Windows?", replyToPermalink: THREAD_URL });
  expect(evaluateFollowUpCheck(watch(), [toRoot], { now: NOW }).nudges.map(nudge => nudge.signal))
    .toEqual(["direct_question"]);
});

it("ignores quoted parent text when classifying", () => {
  const quoted = reply({ body: "> Does this work with Node 18?\n\nYes, on Linux it does." });
  const check = evaluateFollowUpCheck(watch(), [quoted], { now: NOW });
  expect(check.nudges).toEqual([]);
  expect(check.outcomes).toEqual([]);
});

it("cites the reply that carried each outcome", () => {
  const check = evaluateFollowUpCheck(watch(), [
    reply({ id: "a", body: "Thanks a lot!", authorIsOp: true, upvotes: 3, permalink: "https://news.ycombinator.com/item?id=201" }),
    reply({ id: "b", body: "Same here, +1", upvotes: 5, permalink: "https://news.ycombinator.com/item?id=202" }),
    reply({ id: "c", body: "That fixed it.", authorIsOp: true, permalink: "https://news.ycombinator.com/item?id=203" }),
  ], { now: NOW });
  expect(check.nudges).toEqual([
    { signal: "op_confirmed_fix", replyId: "c", permalink: "https://news.ycombinator.com/item?id=203" },
  ]);
  expect(check.outcomes).toEqual([
    { signal: "op_confirmed_fix", replyId: "c", permalink: "https://news.ycombinator.com/item?id=203" },
    { signal: "thank_you", replyId: "a", permalink: "https://news.ycombinator.com/item?id=201" },
    { signal: "upvote", permalink: REPLY_URL, upvotes: 8 },
  ]);
  // One outcome per signal even when several replies carry it.
  const twice = evaluateFollowUpCheck(watch(), [
    reply({ id: "a", body: "Thanks!" }),
    reply({ id: "b", body: "Thank you!" }),
  ], { now: NOW });
  expect(twice.outcomes).toEqual([{ signal: "thank_you", replyId: "a", permalink: "https://news.ycombinator.com/item?id=200" }]);
});

describe("follow-up store (memory backend)", () => {
  const EXPIRES_ISO = new Date(EXPIRES_AT).toISOString();
  const registered = (permalink: string, postedAt = POSTED_AT) => ({ permalink, postedAt });

  it("registers a seven-day watch under the canonical permalink", async () => {
    const { registerFollowUpWatch } = await import("@/lib/followup/store");
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { watch, created } = registerFollowUpWatch(DEV_WORKSPACE_ID, {
      permalink: `${REPLY_URL}&utm_source=chat#105`,
      postedAt: POSTED_AT,
    });
    expect(created).toBe(true);
    expect(watch).toEqual({
      id: expect.any(String),
      workspaceId: DEV_WORKSPACE_ID,
      permalink: REPLY_URL,
      // Without an explicit thread the registered reply is the thread.
      threadPermalink: REPLY_URL,
      postedAt: POSTED_AT,
      expiresAt: EXPIRES_ISO,
      status: "active",
      outcomes: {},
      createdAt: new Date(NOW).toISOString(),
    });
    expect(registerFollowUpWatch(DEV_WORKSPACE_ID, {
      permalink: "https://news.ycombinator.com/item?id=106", threadPermalink: THREAD_URL, postedAt: POSTED_AT,
    }).watch.threadPermalink).toBe(THREAD_URL);
  });

  it("dedupes by workspace and canonical permalink, keeping the first watch", async () => {
    const { registerFollowUpWatch } = await import("@/lib/followup/store");
    const first = registerFollowUpWatch(DEV_WORKSPACE_ID, registered(REPLY_URL));
    const replay = registerFollowUpWatch(DEV_WORKSPACE_ID, {
      permalink: `${REPLY_URL}&utm_source=chat#105`,
      postedAt: "2026-12-02T00:00:00Z",
    });
    expect(replay).toEqual({ watch: first.watch, created: false });
    // The same reply in another workspace, and another reply in this one, are new watches.
    expect(registerFollowUpWatch(OTHER, registered(REPLY_URL)).created).toBe(true);
    expect(registerFollowUpWatch(DEV_WORKSPACE_ID, registered("https://news.ycombinator.com/item?id=106")).created)
      .toBe(true);
  });

  it("lists only active watches, soonest expiring first", async () => {
    const { registerFollowUpWatch, listActiveFollowUpWatches, markFollowUpHandled } =
      await import("@/lib/followup/store");
    const ws = crypto.randomUUID();
    const a = registerFollowUpWatch(ws, registered("https://example.com/a")).watch;
    const expired = registerFollowUpWatch(ws, registered("https://example.com/b", "2026-11-20T00:00:00Z")).watch;
    const c = registerFollowUpWatch(ws, registered("https://example.com/c", "2026-12-02T00:00:00Z")).watch;
    markFollowUpHandled(ws, a.id);
    expect(listActiveFollowUpWatches(ws, NOW).map(active => active.id)).toEqual([c.id]);
    expect(listActiveFollowUpWatches(ws, Date.parse("2026-12-09T00:00:00Z"))).toEqual([]);
    expect(listActiveFollowUpWatches(OTHER, NOW)).toEqual([]);
    expect(expired.expiresAt).toBe("2026-11-27T00:00:00.000Z");
  });

  it("marks a watch handled once, keeping the first handledAt", async () => {
    const { registerFollowUpWatch, markFollowUpHandled, FollowUpWatchNotFound } =
      await import("@/lib/followup/store");
    const ws = crypto.randomUUID();
    const { watch } = registerFollowUpWatch(ws, registered(REPLY_URL));
    const handled = markFollowUpHandled(ws, watch.id, NOW);
    expect(handled).toMatchObject({ status: "handled", handledAt: new Date(NOW).toISOString() });
    expect(markFollowUpHandled(ws, watch.id, NOW + 5_000)).toEqual(handled);
    expect(() => markFollowUpHandled(OTHER, watch.id)).toThrow(FollowUpWatchNotFound);
  });

  it("records each outcome once in the workspace ledger and never appends duplicates on replay", async () => {
    const { registerFollowUpWatch, checkFollowUpWatch } = await import("@/lib/followup/store");
    const { readActiveLedger } = await import("@/lib/ledger/store");
    const ws = crypto.randomUUID();
    const { watch } = registerFollowUpWatch(ws, { ...registered(REPLY_URL), threadPermalink: THREAD_URL });
    const replies = [
      reply({ id: "a", body: "Thanks a lot!", authorIsOp: true, upvotes: 3, permalink: "https://news.ycombinator.com/item?id=201" }),
      reply({ id: "b", body: "Same here, +1", upvotes: 5 }),
      reply({ id: "c", body: "That fixed it.", authorIsOp: true, permalink: "https://news.ycombinator.com/item?id=203" }),
      reply({ id: "d", body: "Does it work offline?" }),
    ];
    const outcomes = () => readActiveLedger(ws, { kind: "outcome" })
      .sort((x, y) => x.outcomeSignal!.localeCompare(y.outcomeSignal!));

    const first = checkFollowUpWatch(ws, watch.id, replies, NOW);
    expect(first.recorded).toBe(3);
    expect(first.check.nudges.map(nudge => nudge.signal)).toEqual(["op_confirmed_fix", "direct_question"]);
    expect(outcomes()).toEqual([
      expect.objectContaining({
        kind: "outcome", outcomeSignal: "op_confirmed_fix", workspaceId: ws, writtenBy: "system",
        sourceUrl: "https://news.ycombinator.com/item?id=203", evidenceRefId: watch.id, topic: "news.ycombinator.com",
      }),
      expect.objectContaining({
        kind: "outcome", outcomeSignal: "thank_you", sourceUrl: "https://news.ycombinator.com/item?id=201",
        evidenceRefId: watch.id, writtenBy: "system",
      }),
      expect.objectContaining({
        kind: "outcome", outcomeSignal: "upvote", sourceUrl: REPLY_URL, evidenceRefId: watch.id,
        writtenBy: "system", summary: expect.stringContaining("8 upvotes"),
      }),
    ]);
    // Summaries use fixed wording: no community reply text reaches the ledger.
    for (const entry of outcomes()) {
      expect(entry.summary).not.toMatch(/that fixed it|thanks a lot|same here/i);
    }
    expect(Object.keys(first.watch.outcomes).sort()).toEqual(["op_confirmed_fix", "thank_you", "upvote"]);
    expect(outcomes().map(entry => entry.id).sort())
      .toEqual(Object.values(first.watch.outcomes).map(outcome => outcome.ledgerEntryId).sort());

    const replay = checkFollowUpWatch(ws, watch.id, replies, NOW + 60_000);
    expect(replay).toMatchObject({ recorded: 0, watch: first.watch });
    // A different thank-you reply is the same outcome for this watch, not a second entry.
    const later = checkFollowUpWatch(ws, watch.id, [reply({ id: "z", body: "Thank you!" })], NOW + 120_000);
    expect(later.recorded).toBe(0);
    expect(outcomes()).toHaveLength(3);
  });

  it("records nothing for a handled or expired watch", async () => {
    const { registerFollowUpWatch, checkFollowUpWatch, markFollowUpHandled } = await import("@/lib/followup/store");
    const { readActiveLedger } = await import("@/lib/ledger/store");
    const ws = crypto.randomUUID();
    const replies = [reply({ body: "That fixed it.", authorIsOp: true }), reply({ body: "Does it work?" })];
    const handled = registerFollowUpWatch(ws, registered("https://example.com/h")).watch;
    markFollowUpHandled(ws, handled.id);
    expect(checkFollowUpWatch(ws, handled.id, replies, NOW)).toMatchObject({
      recorded: 0, check: { status: "handled", nudges: [], outcomes: [] },
    });
    const expired = registerFollowUpWatch(ws, registered("https://example.com/e", "2026-11-20T00:00:00Z")).watch;
    expect(checkFollowUpWatch(ws, expired.id, replies, NOW)).toMatchObject({
      recorded: 0, check: { status: "expired", nudges: [], outcomes: [] },
    });
    expect(readActiveLedger(ws, { kind: "outcome" })).toEqual([]);
  });

  it("returns defensive copies", async () => {
    const { registerFollowUpWatch, listActiveFollowUpWatches, markFollowUpHandled, checkFollowUpWatch } =
      await import("@/lib/followup/store");
    const { watch } = registerFollowUpWatch(DEV_WORKSPACE_ID, registered(REPLY_URL));
    watch.status = "handled";
    watch.outcomes.op_confirmed_fix = { ledgerEntryId: "forged", recordedAt: POSTED_AT };
    expect(watch.permalink).toBe(REPLY_URL);
    const listed = listActiveFollowUpWatches(DEV_WORKSPACE_ID, NOW);
    listed[0]!.permalink = "mutated";
    expect(listActiveFollowUpWatches(DEV_WORKSPACE_ID, NOW)).toEqual([
      expect.objectContaining({ permalink: REPLY_URL, status: "active", outcomes: {} }),
    ]);
    // Mutating what mark/check hand back cannot forge stored state either.
    const stored = markFollowUpHandled(DEV_WORKSPACE_ID, watch.id, NOW);
    const handled = markFollowUpHandled(DEV_WORKSPACE_ID, watch.id, NOW);
    handled.handledAt = "forged";
    handled.outcomes.thank_you = { ledgerEntryId: "forged", recordedAt: POSTED_AT };
    checkFollowUpWatch(DEV_WORKSPACE_ID, watch.id, []).watch.outcomes.upvote = {
      ledgerEntryId: "forged", recordedAt: POSTED_AT,
    };
    expect(markFollowUpHandled(DEV_WORKSPACE_ID, watch.id, NOW)).toEqual(stored);
    expect(markFollowUpHandled(DEV_WORKSPACE_ID, watch.id, NOW).outcomes).toEqual({});
    expect(listActiveFollowUpWatches(DEV_WORKSPACE_ID, NOW)).toEqual([]);
  });

  it("refuses on a non-memory backend until the Neon store exists, and no longer blames an unapproved migration", async () => {
    const { registerFollowUpWatch, listActiveFollowUpWatches, markFollowUpHandled, checkFollowUpWatch } =
      await import("@/lib/followup/store");
    vi.stubEnv("VANTAGE_BACKEND", "neon");
    const ws = crypto.randomUUID();
    const id = crypto.randomUUID();
    const calls = [
      () => registerFollowUpWatch(ws, registered(REPLY_URL)),
      () => listActiveFollowUpWatches(ws),
      () => markFollowUpHandled(ws, id),
      () => checkFollowUpWatch(ws, id, []),
    ];
    for (const call of calls) {
      expect(call).toThrow(/0007 is approved; the Neon store is not implemented yet/);
      expect(call).not.toThrow(/require approved migration/);
    }
  });
});

describe("approved migration 0007", () => {
  const migration = () => readFileSync("drizzle/0007_followups.sql", "utf8");

  /** Column names of one drizzle-kit `CREATE TABLE "name" (...)` statement. */
  function sqlColumns(sql: string, table: string): string[] {
    const start = sql.indexOf(`CREATE TABLE "${table}" (`);
    expect(start).toBeGreaterThanOrEqual(0);
    const body = sql.slice(start, sql.indexOf(");", start));
    return [...body.matchAll(/^\t"([a-z0-9_]+)"/gm)].map(match => match[1]!);
  }

  it("is registered in the migration journal", () => {
    expect(migration()).toMatch(/CREATE TABLE "followup_watches"/);
    const journal = readFileSync("drizzle/meta/_journal.json", "utf8");
    expect(journal).toContain("0007_followups");
  });

  it("matches the Drizzle table column for column and dedupes per workspace + permalink", async () => {
    const sql = migration();
    const { followupWatches } = await import("@/lib/db/schema");
    expect(sqlColumns(sql, "followup_watches").sort()).toEqual(
      Object.values(getTableColumns(followupWatches)).map(column => column.name).sort(),
    );
    expect(sql).toMatch(/CREATE UNIQUE INDEX "followup_watches_workspace_permalink_uidx" ON "followup_watches" \("workspace_id", "permalink"\)/);
    expect(sql).toMatch(/"workspace_id" uuid NOT NULL,/);
    expect(sql).toMatch(/FOREIGN KEY \("workspace_id"\) REFERENCES "public"\."workspaces" \("id"\) ON DELETE cascade/);
    expect(sql).toContain("--> statement-breakpoint");
  });
});

describe("/api/workspace/followups", () => {
  const BASE = "https://vantage.test/api/workspace/followups";
  const EXPIRES_ISO = new Date(EXPIRES_AT).toISOString();

  function call(method: "GET" | "POST" | "PATCH", body: Record<string, unknown> = {}, workspaceId = DEV_WORKSPACE_ID) {
    return new Request(BASE, { method, body: JSON.stringify({ workspaceId, ...body }) });
  }
  const list = (workspaceId = DEV_WORKSPACE_ID) => new Request(`${BASE}?workspaceId=${workspaceId}`);
  const registered = { permalink: REPLY_URL, postedAt: POSTED_AT };
  const replies = [
    reply({ id: "a", body: "Thanks a lot!", authorIsOp: true, upvotes: 3, permalink: "https://news.ycombinator.com/item?id=201" }),
    reply({ id: "b", body: "Same here, +1", upvotes: 5 }),
    reply({ id: "c", body: "That fixed it.", authorIsOp: true, permalink: "https://news.ycombinator.com/item?id=203" }),
    reply({ id: "d", body: "Does it work offline?" }),
  ];
  async function registerWatch() {
    const { POST } = await import("@/app/api/workspace/followups/route");
    const res = await POST(call("POST", { ...registered, threadPermalink: THREAD_URL }));
    expect(res.status).toBe(201);
    return (await res.json() as { watch: FollowUpWatch }).watch;
  }

  it("uses workspace authorization and fails closed on a non-memory backend", async () => {
    const { GET, POST, PATCH } = await import("@/app/api/workspace/followups/route");
    const patch = { id: crypto.randomUUID(), action: "mark_handled" };
    expect((await GET(list(OTHER))).status).toBe(403);
    expect((await POST(call("POST", registered, OTHER))).status).toBe(403);
    expect((await PATCH(call("PATCH", patch, OTHER))).status).toBe(403);
    vi.stubEnv("VANTAGE_BACKEND", "neon");
    session.mockResolvedValue(null);
    expect((await GET(list())).status).toBe(401);
    expect((await POST(call("POST", registered))).status).toBe(401);
    expect((await PATCH(call("PATCH", patch))).status).toBe(401);
    // Signed in to another workspace and asking for this one.
    session.mockResolvedValue({ userId: "private-user", workspaceId: OTHER });
    expect((await GET(list())).status).toBe(403);
    // Authorized, but the store refuses until migration 0007 is approved.
    session.mockResolvedValue({ userId: "private-user", workspaceId: DEV_WORKSPACE_ID });
    for (const res of [await GET(list()), await POST(call("POST", registered)), await PATCH(call("PATCH", patch))]) {
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "request_failed" });
    }
  });

  it("registers a manual reply, replays it idempotently, and lists active watches", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { GET, POST } = await import("@/app/api/workspace/followups/route");
    const res = await POST(call("POST", { ...registered, permalink: `${REPLY_URL}&ref=share`, threadPermalink: THREAD_URL }));
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const watch = (await res.json() as { watch: FollowUpWatch }).watch;
    expect(watch).toMatchObject({
      workspaceId: DEV_WORKSPACE_ID, permalink: REPLY_URL, threadPermalink: THREAD_URL,
      postedAt: POSTED_AT, expiresAt: EXPIRES_ISO, status: "active",
    });
    const replay = await POST(call("POST", { permalink: REPLY_URL, postedAt: "2026-12-02T00:00:00Z" }));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ watch });
    // A reply posted more than seven days ago starts no active watch.
    await POST(call("POST", { permalink: "https://news.ycombinator.com/item?id=106", postedAt: "2026-11-01T00:00:00Z" }));
    const get = await GET(list());
    expect(get.status).toBe(200);
    expect(get.headers.get("cache-control")).toBe("no-store");
    expect((await get.json() as { watches: FollowUpWatch[] }).watches).toEqual([watch]);
  });

  it.each([
    "javascript:alert(1)", "data:text/plain,hi", "https://user:secret@example.com/x",
    "https://user@example.com/x", "ftp://example.com/x", "not a url", "",
  ])("rejects permalink %s on every entry point", async (permalink) => {
    const { POST, PATCH } = await import("@/app/api/workspace/followups/route");
    const watch = await registerWatch();
    for (const res of [
      await POST(call("POST", { ...registered, permalink })),
      await POST(call("POST", { ...registered, threadPermalink: permalink })),
      await PATCH(call("PATCH", { id: watch.id, action: "check", replies: [{ ...replies[0], permalink }] })),
      await PATCH(call("PATCH", { id: watch.id, action: "check", replies: [{ ...replies[0], threadPermalink: permalink }] })),
      await PATCH(call("PATCH", { id: watch.id, action: "check", replies: [{ ...replies[0], replyToPermalink: permalink }] })),
    ]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("rejects unknown fields, actions and values", async () => {
    const { GET, POST, PATCH } = await import("@/app/api/workspace/followups/route");
    const watch = await registerWatch();
    const mark = { id: watch.id, action: "mark_handled" };
    const check = { id: watch.id, action: "check", replies };
    for (const body of [
      { id: watch.id },
      { ...registered, postedAt: "tomorrow" },
      { permalink: REPLY_URL, postedAt: "+275760-09-13T00:00:00Z" },
      { permalink: REPLY_URL },
    ]) {
      expect((await POST(call("POST", body))).status, JSON.stringify(body)).toBe(400);
    }
    for (const query of [
      "", "extra=1", `workspaceId=${DEV_WORKSPACE_ID}&workspaceId=${DEV_WORKSPACE_ID}`,
      "workspaceId=a&workspaceId=b", "workspaceId=nope",
    ]) {
      expect((await GET(new Request(query ? `${BASE}?${query}` : BASE))).status, query).toBe(400);
    }
    for (const body of [
      { id: watch.id, action: "delete" },
      { ...mark, replies },
      { ...check, replies: [{ ...replies[0], authorIsOp: "yes" }] },
      { ...check, replies: [{ ...replies[0], extra: 1 }] },
      { ...check, replies: [{ body: "Does it work?" }] },
      { ...check, replies: [{ ...replies[0], upvotes: -1 }] },
      { id: "not-a-uuid", action: "mark_handled" },
    ]) {
      expect((await PATCH(call("PATCH", body))).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("marks a watch handled idempotently and reports an unknown watch as 404", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { GET, PATCH } = await import("@/app/api/workspace/followups/route");
    const watch = await registerWatch();
    const mark = call("PATCH", { id: watch.id, action: "mark_handled" });
    const first = await PATCH(mark);
    expect(first.status).toBe(200);
    const handled = { ...watch, status: "handled", handledAt: new Date(NOW).toISOString() };
    expect(await first.json()).toEqual({ watch: handled });
    vi.setSystemTime(NOW + 60_000);
    expect(await (await PATCH(call("PATCH", { id: watch.id, action: "mark_handled" }))).json()).toEqual({ watch: handled });
    expect((await (await GET(list())).json() as { watches: FollowUpWatch[] }).watches).toEqual([]);
    // A handled watch no longer observes anything.
    const late = await PATCH(call("PATCH", { id: watch.id, action: "check", replies }));
    expect(late.status).toBe(200);
    expect(late.headers.get("cache-control")).toBe("no-store");
    expect(await late.json()).toEqual({ watch: handled, check: { status: "handled", nudges: [], outcomes: [] } });
    const missing = await PATCH(call("PATCH", { id: crypto.randomUUID(), action: "mark_handled" }));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
  });

  it("nudges nothing for replies that are not on the watched thread", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { POST, PATCH } = await import("@/app/api/workspace/followups/route");
    // Registered without a thread URL, so the reply itself is the thread.
    const watch = (await (await POST(call("POST", registered))).json() as { watch: FollowUpWatch }).watch;
    const res = await PATCH(call("PATCH", { id: watch.id, action: "check", replies }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      watch: { outcomes: {} },
      check: { status: "active", nudges: [], outcomes: [] },
    });
  });

  it("runs a check, records outcomes once, and logs aggregates only", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { PATCH } = await import("@/app/api/workspace/followups/route");
    const { readActiveLedger } = await import("@/lib/ledger/store");
    const watch = await registerWatch();
    log.mockClear();
    const check = call("PATCH", { id: watch.id, action: "check", replies });
    const first = await PATCH(check);
    expect(first.status).toBe(200);
    const body = await first.json() as { watch: FollowUpWatch; check: FollowUpCheck };
    expect(body.check.nudges.map(nudge => nudge.signal)).toEqual(["op_confirmed_fix", "direct_question"]);
    expect(Object.keys(body.watch.outcomes).sort()).toEqual(["op_confirmed_fix", "thank_you", "upvote"]);
    const outcomes = () => readActiveLedger(DEV_WORKSPACE_ID, { kind: "outcome" }).filter(e => e.evidenceRefId === watch.id);
    expect(outcomes()).toHaveLength(3);
    // Replaying the same check over HTTP appends nothing.
    const replay = await PATCH(call("PATCH", { id: watch.id, action: "check", replies }));
    expect(await replay.json()).toEqual(body);
    expect(outcomes()).toHaveLength(3);
    expect(log.mock.calls).toEqual([
      ["followup_watches", { operation: "check", count: 2, recorded: 3 }],
      ["followup_watches", { operation: "check", count: 2, recorded: 0 }],
    ]);
    // Logs carry counts only: no permalinks, reply text, or ids.
    const logged = JSON.stringify(log.mock.calls);
    for (const secret of [REPLY_URL, "That fixed it", watch.id, DEV_WORKSPACE_ID]) {
      expect(logged).not.toContain(secret);
    }
  });
});
