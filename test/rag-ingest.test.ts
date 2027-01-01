import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/pg-proxy";

const queries: { sql: string; params: unknown[] }[] = [];
vi.mock("@/lib/db/client", () => ({
  getDb: () => drizzle(async (sql: string, params: unknown[]) => {
    queries.push({ sql, params });
    return { rows: /insert into "evidence" /.test(sql) ? [["evidence-1"]] : [] };
  }),
  hasDatabaseUrl: () => true,
}));

import { retireDocuments, ingestEvidence, listMemoryEvidence, resetMemoryEvidence, retireEvidence, type EvidenceChunk, type EvidenceDocument } from "@/lib/rag/ingest";

const WS = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2027-01-02T10:00:00.000Z");
const doc = { source: "onboarding", externalId: "profile", title: "Profile", body: "Acme finds threads." };
const live = (workspaceId: string) => listMemoryEvidence(workspaceId).filter((row) => !row.expiresAt || row.expiresAt > new Date().toISOString());

beforeEach(() => {
  queries.length = 0;
  resetMemoryEvidence();
  vi.unstubAllEnvs();
});

describe("ingestEvidence", () => {
  it("chunks, embeds and saves with a content hash, and keeps lexical text without an AI binding", async () => {
    const saved: { document: EvidenceDocument; chunks: EvidenceChunk[] }[] = [];
    const save = async (_ws: string, document: EvidenceDocument, chunks: EvidenceChunk[]) => { saved.push({ document, chunks }); };
    await ingestEvidence(WS, [doc], { save, ai: null, now: () => NOW });
    await ingestEvidence(WS, [doc], { save, embed: async (texts) => texts.map(() => [1, 2]), now: () => NOW });
    await ingestEvidence(WS, [doc], { save, embed: async () => { throw new Error("down"); }, now: () => NOW });
    expect(saved[0]!.document.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(saved[1]!.document.contentHash).toBe(saved[0]!.document.contentHash);
    expect(saved[0]!.document).toMatchObject({ url: null, expiresAt: null, retrievedAt: NOW.toISOString() });
    expect(saved.map((entry) => entry.chunks[0]!.embedding)).toEqual([null, [1, 2], null]);
  });

  it("keeps only the last version when one call holds two", async () => {
    vi.stubEnv("VANTAGE_BACKEND", "memory");
    await ingestEvidence(WS, [doc, { ...doc, body: "Newer text." }], { ai: null });
    expect(live(WS).map((row) => row.body)).toEqual(["Newer text."]);
  });

  it("does not retire other documents when an id is empty", async () => {
    vi.stubEnv("VANTAGE_BACKEND", "memory");
    await ingestEvidence(WS, [doc], { ai: null });
    await ingestEvidence(WS, [{ ...doc, externalId: "", body: "No id." }], { ai: null });
    expect(live(WS).map((row) => row.body).sort()).toEqual(["Acme finds threads.", "No id."]);
  });

  it("retires only the documents it is given", async () => {
    vi.stubEnv("VANTAGE_BACKEND", "memory");
    await ingestEvidence(WS, [{ ...doc, externalId: "old" }, { ...doc, externalId: "new" }], { ai: null });
    await retireDocuments(WS, doc.source, ["old"]);
    expect(live(WS).map((row) => row.externalId)).toEqual(["new"]);
  });

  it("is idempotent and retires older snapshots of the same source and id, one workspace only", async () => {
    vi.stubEnv("VANTAGE_BACKEND", "memory");
    await ingestEvidence(OTHER, [doc], { ai: null });
    await ingestEvidence(WS, [doc], { ai: null });
    await ingestEvidence(WS, [doc], { ai: null });
    expect(listMemoryEvidence(WS)).toHaveLength(1);
    await ingestEvidence(WS, [{ ...doc, body: "Acme now does replies." }, { ...doc, externalId: "positioning" }], { ai: null });
    expect(live(WS).map((row) => row.body).sort()).toEqual(["Acme finds threads.", "Acme now does replies."]);
    expect(live(WS).filter((row) => row.externalId === "profile").map((row) => row.body)).toEqual(["Acme now does replies."]);
    await retireEvidence(WS, "onboarding", ["positioning"]);
    expect(live(WS).map((row) => row.externalId)).toEqual(["positioning"]);
    expect(live(OTHER)).toHaveLength(1);
  });

  it("scopes every database write to the workspace", async () => {
    await ingestEvidence(WS, [doc], { ai: null });
    await retireEvidence(WS, "website");
    expect(queries.map((query) => query.sql.split(" ")[0])).toEqual(["insert", "insert", "update", "update"]);
    for (const query of queries) expect(query.params).toContain(WS);
    for (const query of queries.filter((entry) => entry.sql.startsWith("update"))) {
      expect(query.sql).toMatch(/"evidence"\."workspace_id" = \$/);
    }
  });
});
