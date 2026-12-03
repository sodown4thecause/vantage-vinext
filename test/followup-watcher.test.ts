import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FollowUpReply, FollowUpWatch } from "@/lib/followup/types";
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

beforeEach(() => vi.stubEnv("VANTAGE_BACKEND", "memory"));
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
