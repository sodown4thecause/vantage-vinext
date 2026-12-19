import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LedgerEntry } from "@/lib/ledger/types";
import { DEV_WORKSPACE_ID } from "@/lib/workspace/access";

const OTHER = "00000000-0000-4000-8000-000000000002";
const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/client", () => ({ getDb: () => { throw new Error("Database unavailable"); } }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: session }));

const input = {
  kind: "competitor_event" as const,
  topic: "  Developer Tools ",
  summary: "Private competitor summary",
  sourceUrl: "https://example.com/private-path",
  writtenBy: "workflow:gtm" as const,
};

function request(method: "GET" | "POST", workspaceId = DEV_WORKSPACE_ID, body = {}) {
  const url = "https://vantage.test/api/workspace/ledger";
  return method === "GET"
    ? new Request(`${url}?workspaceId=${workspaceId}`)
    : new Request(url, { method, body: JSON.stringify({ workspaceId, ...input, ...body }) });
}

beforeEach(() => vi.stubEnv("VANTAGE_BACKEND", "memory"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
  session.mockReset();
});

it("isolates workspaces and rejects foreign supersession", async () => {
  const { appendLedgerEntry, readActiveLedger } = await import("@/lib/ledger/store");
  const { POST } = await import("@/app/api/workspace/ledger/route");
  const foreign = appendLedgerEntry(OTHER, input);
  expect(readActiveLedger(DEV_WORKSPACE_ID)).not.toContainEqual(foreign);
  const res = await POST(request("POST", DEV_WORKSPACE_ID, { supersedesId: foreign.id }));
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "invalid_supersedes_id" });
});

it("uses workspace authorization and fails closed when the database is unavailable", async () => {
  const { GET, POST } = await import("@/app/api/workspace/ledger/route");
  expect((await GET(request("GET", OTHER))).status).toBe(403);
  expect((await POST(request("POST", OTHER))).status).toBe(403);
  vi.stubEnv("VANTAGE_BACKEND", "neon");
  session.mockResolvedValue(null);
  expect((await GET(request("GET"))).status).toBe(401);
  expect((await POST(request("POST"))).status).toBe(401);
  session.mockResolvedValue({ userId: "private-user", workspaceId: DEV_WORKSPACE_ID });
  expect((await GET(request("GET"))).status).toBe(500);
  expect((await POST(request("POST"))).status).toBe(500);
});

it.each(["javascript:alert(1)", "data:text/plain,hi", "https://user:secret@example.com", "https://user@example.com"])(
  "rejects forbidden source URL %s",
  async (sourceUrl) => {
    const { POST } = await import("@/app/api/workspace/ledger/route");
    expect((await POST(request("POST", DEV_WORKSPACE_ID, { sourceUrl }))).status).toBe(400);
  },
);

it("rejects unknown fields and invalid query or entry values", async () => {
  const { GET, POST } = await import("@/app/api/workspace/ledger/route");
  for (const invalid of [{ id: crypto.randomUUID() }, { validUntil: "tomorrow" }, { outcomeSignal: "upvote" }, { kind: "invalid" }]) {
    expect((await POST(request("POST", DEV_WORKSPACE_ID, invalid))).status).toBe(400);
  }
  const url = request("GET").url;
  for (const query of ["kind=invalid", "extra=1", "topic=a&topic=b", "asOf=tomorrow"]) {
    expect((await GET(new Request(`${url}&${query}`))).status).toBe(400);
  }
});

it("filters by snapshot time, normalized topic, and kind after resolving supersession", async () => {
  const { appendLedgerEntry, readActiveLedger } = await import("@/lib/ledger/store");
  vi.useFakeTimers();
  const workspaceId = crypto.randomUUID();
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  const original = appendLedgerEntry(workspaceId, input);
  const expiring = appendLedgerEntry(workspaceId, { ...input, validUntil: "2026-12-02T00:00:00Z" });
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
  const correction = appendLedgerEntry(workspaceId, {
    ...input, topic: "different", kind: "correction", writtenBy: "founder", supersedesId: original.id,
  });
  expect(original.topic).toBe("developer tools");
  expect(readActiveLedger(workspaceId, { asOf: "2026-12-01T12:00:00Z", topic: " DEVELOPER TOOLS " }))
    .toEqual([expiring, original]);
  expect(readActiveLedger(workspaceId, { kind: "competitor_event" })).toEqual([]);
  expect(readActiveLedger(workspaceId)).toEqual([correction]);
});

it("returns defensive copies and logs only operation and aggregate counts", async () => {
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  const { GET, POST } = await import("@/app/api/workspace/ledger/route");
  const { readActiveLedger } = await import("@/lib/ledger/store");
  const res = await POST(request("POST"));
  expect(res.status).toBe(201);
  const { entry } = await res.json() as { entry: LedgerEntry };
  const ledger = readActiveLedger(DEV_WORKSPACE_ID, { topic: input.topic });
  ledger[0].summary = "mutated";
  const get = await GET(request("GET"));
  expect(get.status).toBe(200);
  expect((await get.json() as { entries: LedgerEntry[] }).entries).toContainEqual(entry);
  expect(log.mock.calls).toEqual([
    ["workspace_ledger", { operation: "append", count: 1 }],
    ["workspace_ledger", { operation: "read", count: 1 }],
  ]);
  const { appendLedgerEntry } = await import("@/lib/ledger/store");
  const workspaceId = crypto.randomUUID();
  const appended = appendLedgerEntry(workspaceId, input);
  appended.sourceUrl = "mutated";
  expect(readActiveLedger(workspaceId)[0].sourceUrl).toBe(input.sourceUrl);
});

it("registers approved 0006_workspace_ledger in the migration journal", () => {
  expect(readFileSync("drizzle/0006_workspace_ledger.sql", "utf8"))
    .toMatch(/CREATE TABLE "workspace_ledger"/);
  expect(readFileSync("drizzle/meta/_journal.json", "utf8")).toContain("0006_workspace_ledger");
});
