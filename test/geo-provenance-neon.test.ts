import { neon } from "@neondatabase/serverless";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-http";
import { afterAll, expect, it, vi } from "vitest";

import { getDb, schema } from "@/lib/db/client";
import { workspaces } from "@/lib/db/schema";
import { createNeonGeoProvenanceStore } from "@/lib/geo/provenance/neon";

import { describeWithDb } from "./helpers/db";

const created: string[] = [];

async function createWorkspace(): Promise<string> {
  const id = crypto.randomUUID();
  created.push(id);
  await getDb()
    .insert(workspaces)
    .values({ id, name: "Geo test", slug: `geo-${id.slice(0, 8)}` });
  return id;
}

afterAll(async () => {
  if (created.length === 0) return;
  await getDb().delete(workspaces).where(inArray(workspaces.id, created));
});

it("sends the observation upsert and citation replacement in one Neon HTTP transaction", async () => {
  const workspaceId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const observationId = crypto.randomUUID();
  const upsert = /^insert into "geo_observations"/;
  const deleteCitations = /^delete from "geo_citations"/;
  const insertCitations = /^insert into "geo_citations"/;
  const result = ({ query }: { query: string }) => {
    const id = /^select/.test(query) ? runId : upsert.test(query) ? observationId : null;
    return {
      fields: id ? [{ name: "id", dataTypeID: 2950 }] : [],
      rows: id ? [[id]] : [],
    };
  };
  const fetch = vi.fn(async (_url: string, request: RequestInit) => {
    const body = JSON.parse(String(request.body));
    return Response.json(body.queries ? { results: body.queries.map(result) } : result(body));
  });
  vi.stubGlobal("fetch", fetch);
  try {
    const db = drizzle(neon("postgresql://test:test@invalid.test/geo"), { schema });
    const store = createNeonGeoProvenanceStore(db);
    await expect(store.record({
      workspaceId,
      operationId: "op-atomic",
      prompt: "Best devtool",
      observations: [{ engine: "chatgpt", citations: [{ url: "https://x.test/a" }] }],
    })).resolves.toEqual({ runId, observationIds: [observationId] });

    expect(fetch.mock.calls.map(([, request]) => JSON.parse(String(request.body)))).toEqual([
      expect.objectContaining({ query: expect.stringMatching(/^insert into "geo_runs"/) }),
      expect.objectContaining({ query: expect.stringMatching(/^select/) }),
      { queries: [upsert, deleteCitations, insertCitations].map(pattern =>
        expect.objectContaining({ query: expect.stringMatching(pattern) })
      ) },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["getRun", "listRuns"] as const)("%s reads answers and citations from one snapshot", async method => {
  const workspaceId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const observationId = crypto.randomUUID();
  const citationId = crypto.randomUUID();
  const createdAt = "2026-11-12T00:00:00.000Z";

  const result = ({ query }: { query: string }, sameSnapshot: boolean) => {
    const table = / from "([^"]+)"/.exec(query)?.[1];
    const url = sameSnapshot ? "https://x.test/initial" : "https://x.test/replacement";
    const fixtures = {
      geo_runs: [
        runId, workspaceId, null, "op-snapshot", "Best devtool", "best devtool",
        null, null, "geo", createdAt, createdAt,
      ],
      geo_observations: [
        observationId, workspaceId, runId, "chatgpt", "api", "ok", null, null,
        null, null, null, "initial", null, null, createdAt,
      ],
      geo_citations: [
        citationId, workspaceId, observationId, url, "x.test", null, null, null,
        null, createdAt,
      ],
    };
    switch (table) {
      case "geo_runs":
      case "geo_observations":
      case "geo_citations":
        return { fields: fixtures[table].map(() => ({ dataTypeID: 25 })), rows: [fixtures[table]] };
      default:
        return { fields: [], rows: [] };
    }
  };

  vi.stubGlobal("fetch", async (_url: string, request: RequestInit) => {
    const body = JSON.parse(String(request.body));
    if (body.queries) {
      const sameSnapshot = /^set transaction isolation level repeatable read\b/i.test(body.queries[0].query);
      return Response.json({
        results: body.queries.map((query: { query: string }) => result(query, sameSnapshot)),
      });
    }
    // A writer commits a replacement between the independent observation and citation reads.
    return Response.json(result(body, false));
  });

  try {
    const db = drizzle(neon("postgresql://test:test@invalid.test/geo"), { schema });
    const store = createNeonGeoProvenanceStore(db);
    const runs = method === "getRun"
      ? [await store.getRun(workspaceId, runId)]
      : await store.listRuns(workspaceId, { operationId: "op-snapshot", limit: 1 });

    expect(runs).toMatchObject([{
      runId,
      observations: [{
        rawAnswer: "initial",
        citations: [{ url: "https://x.test/initial" }],
      }],
    }]);
  } finally {
    vi.unstubAllGlobals();
  }
});

describeWithDb("neon geo provenance", () => {
  it("records idempotently and scopes reads by workspace", async () => {
    const store = createNeonGeoProvenanceStore();
    const workspaceId = await createWorkspace();
    const otherId = await createWorkspace();

    const input = {
      workspaceId,
      operationId: "op-1",
      prompt: "Best devtool",
      observations: [
        {
          engine: "chatgpt",
          accessMode: "api" as const,
          status: "ok" as const,
          rawAnswer: "answer",
          citations: [{ url: "https://x.test/a", title: "A", position: 1 }],
        },
      ],
    };

    const a = await store.record(input);
    const b = await store.record(input);
    expect(a.runId).toBe(b.runId);

    const run = await store.getRun(workspaceId, a.runId);
    expect(run?.observations).toHaveLength(1);
    expect(run?.observations[0]?.citations).toHaveLength(1);
    expect(run?.observations[0]?.citations[0]).toMatchObject({
      url: "https://x.test/a",
      domain: "x.test",
      position: 1,
    });

    expect(await store.getRun(otherId, a.runId)).toBeNull();
    expect(await store.listRuns(otherId)).toEqual([]);
    expect(
      await store.listRuns(workspaceId, { operationId: "op-1" }),
    ).toHaveLength(1);
  });

  it("keeps one observation and one matching citation set across concurrent writes and retries", async () => {
    const store = createNeonGeoProvenanceStore();
    const workspaceId = await createWorkspace();
    const record = (version: string, citations = [{ url: `https://x.test/${version}` }]) =>
      store.record({
        workspaceId,
        operationId: "op-parallel",
        prompt: "Best devtool",
        observations: [{ engine: "chatgpt", rawAnswer: version, citations }],
      });
    const first = await record("initial");
    const writes = await Promise.all([
      record("a"), record("b"), record("a"), record("b"),
    ]);
    for (const write of writes) expect(write).toEqual(first);

    const run = await store.getRun(workspaceId, first.runId);
    expect(run?.observations).toHaveLength(1);
    const observation = run?.observations[0];
    expect(["a", "b"]).toContain(observation?.rawAnswer);
    expect(observation?.citations.map(citation => citation.url)).toEqual([
      `https://x.test/${observation?.rawAnswer}`,
    ]);

    expect(await record("empty", [])).toEqual(first);
    const cleared = await store.getRun(workspaceId, first.runId);
    expect(cleared?.observations[0]).toMatchObject({ rawAnswer: "empty", citations: [] });
  });

  it("keeps the prior answer and citations when a replacement fails", async () => {
    const store = createNeonGeoProvenanceStore();
    const workspaceId = await createWorkspace();
    const input = { workspaceId, operationId: "op-rollback", prompt: "Best devtool" };
    const { runId } = await store.record({
      ...input,
      observations: [{
        engine: "chatgpt",
        rawAnswer: "initial",
        citations: [{ url: "https://x.test/initial", position: 1 }],
      }],
    });
    const initial = await store.getRun(workspaceId, runId);
    expect(initial?.observations[0]?.citations).toHaveLength(1);

    // A value outside PostgreSQL's integer range fails during citation insertion.
    await expect(store.record({
      ...input,
      observations: [{
        engine: "chatgpt",
        rawAnswer: "replacement",
        citations: [{ url: "https://x.test/replacement", position: 2_147_483_648 }],
      }],
    })).rejects.toThrow();
    expect(await store.getRun(workspaceId, runId)).toEqual(initial);
  });
});
