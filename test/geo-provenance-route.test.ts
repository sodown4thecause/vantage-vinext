import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

/**
 * Contract for GET /api/workspace/geo/provenance. Reads are workspace-scoped and
 * unauthorized/unknown workspaces are indistinguishable (404), matching the
 * first-scan route.
 */
async function loadRoute() {
  return await import("@/app/api/workspace/geo/provenance/route");
}

function get(query: string) {
  return new Request(`https://vantage.test/api/workspace/geo/provenance${query}`);
}

async function seed() {
  const { getGeoProvenanceService } = await import("@/lib/geo/provenance/service");
  return getGeoProvenanceService().record({
    workspaceId: DEV_WORKSPACE_ID,
    operationId: "op-1",
    prompt: "best dev tools",
    observations: [
      {
        engine: "chatgpt",
        accessMode: "api",
        status: "ok",
        rawAnswer: "answer",
        citations: [{ url: "https://x.test/a", title: "A", position: 1 }],
      },
    ],
  });
}

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
  const { resetGeoProvenanceService } = await import("@/lib/geo/provenance/service");
  resetGeoProvenanceService();
});

describe("GET /api/workspace/geo/provenance", () => {
  it("returns an empty list for an authorized workspace", async () => {
    const { GET } = await loadRoute();
    const res = await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ runs: [] });
  });

  it("404s for unknown, missing or invalid workspace ids", async () => {
    const { GET } = await loadRoute();
    expect((await GET(get(`?workspaceId=${OTHER_WORKSPACE_ID}`))).status).toBe(404);
    expect((await GET(get(`?workspaceId=${OTHER_WORKSPACE_ID}&limit=51`))).status).toBe(404);
    expect((await GET(get(""))).status).toBe(404);
    expect((await GET(get("?workspaceId=not-a-uuid"))).status).toBe(404);
  });

  it("lists recorded runs with observations and citations", async () => {
    const { runId } = await seed();
    const { GET } = await loadRoute();
    const body = (await (await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}`))).json()) as Record<
      string,
      any
    >;

    expect(body.runs).toHaveLength(1);
    expect(body.runs[0].runId).toBe(runId);
    expect(body.runs[0].observations[0].engine).toBe("chatgpt");
    expect(body.runs[0].observations[0].citations[0].url).toBe("https://x.test/a");
    expect(typeof body.runs[0].observations[0].observationId).toBe("string");
    expect(typeof body.runs[0].observations[0].citations[0].citationId).toBe("string");
  });

  it("returns one run by id and 404s for unknown or foreign runs", async () => {
    const { runId } = await seed();
    const { GET } = await loadRoute();

    const ok = await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}&runId=${runId}&limit=51`));
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as Record<string, any>;
    expect(body.run.runId).toBe(runId);

    expect(
      (
        await GET(
          get(`?workspaceId=${DEV_WORKSPACE_ID}&runId=${crypto.randomUUID()}`),
        )
      ).status,
    ).toBe(404);
    expect(
      (await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}&runId=nope`))).status,
    ).toBe(404);
  });

  it("filters by operationId and limit", async () => {
    await seed();
    const { getGeoProvenanceService } = await import("@/lib/geo/provenance/service");
    await getGeoProvenanceService().record({
      workspaceId: DEV_WORKSPACE_ID,
      operationId: "op-2",
      prompt: "other",
      observations: [{ engine: "perplexity" }],
    });

    const { GET } = await loadRoute();
    const filtered = (await (
      await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}&operationId=op-2`))
    ).json()) as Record<string, any>;
    expect(filtered.runs).toHaveLength(1);
    expect(filtered.runs[0].operationId).toBe("op-2");

    const limited = (await (
      await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}&limit=1`))
    ).json()) as Record<string, any>;
    expect(limited.runs).toHaveLength(1);
  });

  it.each(["", "nope", "-1", "0", "1.5", "51"])(
    "rejects an invalid list limit (%j)",
    async limit => {
      const { GET } = await loadRoute();
      const res = await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}&limit=${limit}`));
      expect(res.status).toBe(400);
    },
  );

  it("defaults to 20 runs and accepts the upper bound of 50", async () => {
    const { getGeoProvenanceService } = await import("@/lib/geo/provenance/service");
    const store = getGeoProvenanceService();
    for (let index = 0; index < 21; index++) {
      await store.record({
        workspaceId: DEV_WORKSPACE_ID,
        operationId: `op-${index}`,
        prompt: "best dev tools",
        observations: [],
      });
    }

    const { GET } = await loadRoute();
    const route = `?workspaceId=${DEV_WORKSPACE_ID}`;
    const defaultResponse = await GET(get(route));
    expect(await defaultResponse.json()).toHaveProperty("runs.length", 20);
    const maxResponse = await GET(get(`${route}&limit=50`));
    expect(await maxResponse.json()).toHaveProperty("runs.length", 21);
  });
});
