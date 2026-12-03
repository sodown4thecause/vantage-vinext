import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as ledgerGet, POST as ledgerPost } from "@/app/api/workspace/ledger/route";
import { GET as exemplarGet, POST as exemplarPost } from "@/app/api/workspace/exemplars/route";
import { POST as orchestrate } from "@/app/api/workspace/orchestrator/route";
import { getExemplarStore } from "@/lib/exemplars/store";
import { appendLedgerEntryAsync, InvalidLedgerSupersession, readLedgerEntryAsync } from "@/lib/ledger/store";
import type { SaveExemplarInput } from "@/lib/exemplars/types";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const id = "00000000-0000-4000-8000-000000000002";
const query = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", async () => {
  const { drizzle } = await import("drizzle-orm/neon-http");
  const client = drizzle(query as never);
  return { getDb: () => client };
});
vi.mock("@/lib/workspace/access", () => ({
  memoryBackend: () => false,
  authorizeWorkspace: async () => ({ ok: true, workspaceId, userId: "test-user" }),
}));
vi.mock("@/lib/analytics/posthog", () => ({ requestAnalytics: async () => ({}) }));

const timestamp = "2026-12-01T12:00:00.000Z";
const ledgerInput = {
  kind: "competitor_event",
  topic: " Tools ",
  summary: "Example update",
  sourceUrl: "https://example.com/",
  writtenBy: "workflow:gtm",
} as const;
const exemplarInput: SaveExemplarInput = {
  source: { community: "hn", threadId: "42", permalink: "https://example.com/?utm_source=test", postedAt: timestamp },
  excerpt: "Example",
  judgment: "preferred",
  why: "Specific advice",
  tags: [],
  consent: { consentToStore: true, useForLearning: true },
  policyVersion: "1",
};
const exemplarRow = [
  id, workspaceId, "hn", "42", exemplarInput.source.permalink, "https://example.com/", timestamp,
  "Example", "preferred", "Specific advice", [], exemplarInput.consent, "1", null, null,
  null, null, "saved", "train", timestamp,
];

function request(path: string, input?: object) {
  const url = `https://example.test/api/workspace/${path}`;
  return input
    ? new Request(url, { method: "POST", body: JSON.stringify({ workspaceId, ...input }) })
    : new Request(url);
}

beforeEach(() => query.mockReset().mockResolvedValue({ rows: [] }));
afterEach(() => vi.restoreAllMocks());

it("uses a workspace-scoped snapshot and correlated supersession query through the ledger route", async () => {
  const response = await ledgerGet(request(`ledger?workspaceId=${workspaceId}&asOf=${timestamp}&topic=TOOLS&kind=competitor_event`));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ entries: [] });
  const [[sql, params]] = query.mock.calls;
  expect(sql).toMatch(/where \("workspace_ledger"\."workspace_id" = \$1/);
  expect(sql).toMatch(/"workspace_ledger"\."created_at" <= /);
  expect(sql).toMatch(/"valid_until" is null or "workspace_ledger"\."valid_until" > /);
  expect(sql).toMatch(/not exists \(select .+ from "workspace_ledger" "successor"/);
  expect(sql).toContain('"successor"."workspace_id" = "workspace_ledger"."workspace_id"');
  expect(sql).toContain('"successor"."supersedes_id" = "workspace_ledger"."id"');
  expect(sql).toMatch(/"successor"\."created_at" <= /);
  expect(sql).toMatch(/order by "workspace_ledger"\."created_at" desc/);
  expect(params).toEqual([workspaceId, timestamp, timestamp, timestamp, "tools", "competitor_event"]);
});

it("rejects a supersession ID outside the workspace before inserting", async () => {
  await expect(appendLedgerEntryAsync(workspaceId, { ...ledgerInput, supersedesId: id }))
    .rejects.toBeInstanceOf(InvalidLedgerSupersession);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).toMatch(/where \("workspace_ledger"\."workspace_id" = \$1 and "workspace_ledger"\."id" = \$2\)/);
  expect(query.mock.calls[0][1]).toEqual([workspaceId, id, 1]);
});

it("appends through the ledger route and maps a scoped read back to the public entry", async () => {
  const row = [id, workspaceId, "competitor_event", "tools", "Example update", "https://example.com/",
    null, null, null, "workflow:gtm", null, timestamp];
  query.mockResolvedValue({ rows: [row] });
  const response = await ledgerPost(request("ledger", ledgerInput));
  expect(response.status).toBe(201);
  const entry = { ...ledgerInput, topic: "tools", id, workspaceId, createdAt: timestamp };
  expect(await response.json()).toEqual({ entry });
  expect(query.mock.calls[0][0]).toMatch(/insert into "workspace_ledger"/);
  expect(query.mock.calls[0][1]).toEqual(expect.arrayContaining([workspaceId, "tools"]));
  await expect(readLedgerEntryAsync(workspaceId, id)).resolves.toEqual(entry);
  expect(query.mock.calls[1][1]).toEqual([workspaceId, id, 1]);
});

it("routes a content recommendation through the database-backed ledger", async () => {
  const response = await orchestrate(request("orchestrator", { workflow: "content" }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ recommendation: { action: "baseline" } });
  expect(query.mock.calls[0][1][0]).toBe(workspaceId);
});

it("scopes exemplar listing and maps a wrapped unique violation to HTTP 409", async () => {
  query.mockResolvedValueOnce({ rows: [exemplarRow] });
  const list = await exemplarGet(request(`exemplars?workspaceId=${workspaceId}`));
  expect(list.status).toBe(200);
  expect(await list.json()).toMatchObject({ exemplars: [{ id, source: { permalink: "https://example.com/" } }] });
  expect(query.mock.calls[0][0]).toMatch(/where "exemplars"\."workspace_id" = \$1/);
  expect(query.mock.calls[0][1]).toEqual([workspaceId]);

  query.mockRejectedValueOnce(Object.assign(new Error("duplicate"), {
    code: "23505", constraint: "exemplars_workspace_permalink_uidx",
  }));
  const conflict = await exemplarPost(request("exemplars", exemplarInput));
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual({ error: "duplicate_permalink" });
  expect(query.mock.calls[1][0]).toMatch(/insert into "exemplars"/);
  expect(query.mock.calls[1][1]).toEqual(expect.arrayContaining([workspaceId, "https://example.com/"]));
});

it("scopes exemplar lookup, exclusion, restoration and deletion by both workspace and ID", async () => {
  const store = getExemplarStore();
  await expect(store.get(workspaceId, id)).resolves.toBeNull();
  await expect(store.exclude(workspaceId, id)).resolves.toBeNull();
  await expect(store.restore(workspaceId, id)).resolves.toBeNull();
  await expect(store.delete(workspaceId, id)).resolves.toBe(false);
  for (const [sql, params] of query.mock.calls) {
    expect(sql).toMatch(/where \("exemplars"\."workspace_id" = \$\d+ and "exemplars"\."id" = \$\d+\)/);
    expect(params.slice(-2)).toEqual([workspaceId, id]);
  }
});

it("applies the learning opt-in gate and reports counts only", async () => {
  const excluded = exemplarRow.with(17, "excluded");
  const optedOut = exemplarRow.with(11, { consentToStore: true, useForLearning: false });
  query.mockResolvedValue({ rows: [exemplarRow, excluded, optedOut] });
  const store = getExemplarStore();
  await expect(store.learning(workspaceId)).resolves.toHaveLength(1);
  await expect(store.metrics(workspaceId)).resolves.toEqual({
    total: 3, saved: 2, excluded: 1, eligible: 1,
    byCommunity: { hn: 3 }, byJudgment: { preferred: 3, no_reply: 0 },
    bySplit: { train: 3, holdout: 0 }, byMonth: { "2026-12": 3 },
  });
  for (const [sql, params] of query.mock.calls) {
    expect(sql).toMatch(/where "exemplars"\."workspace_id" = \$1/);
    expect(params).toEqual([workspaceId]);
  }
});
