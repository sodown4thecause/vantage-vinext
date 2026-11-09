import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

/**
 * Contract for GET/POST /api/workspace/artifacts, pinned in
 * test/fixtures/parity/contracts.json row 3 from the OpenNext baseline
 * (sodown4thecause/vantage@71c667a). Statuses and bodies follow
 * app/api/workspace/artifacts/route.ts there: 400 invalid_request,
 * authorization status + {error:"forbidden"}, 409 limit_reached, 201 {artifact}.
 */
async function loadRoute() {
  return await import("@/app/api/workspace/artifacts/route");
}

const get = (query: string) =>
  new Request(`https://vantage.test/api/workspace/artifacts${query}`);

const post = (body: unknown) =>
  new Request("https://vantage.test/api/workspace/artifacts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const textBlock = { type: "text", text: "Evidence worth keeping." };

const validBody = {
  workspaceId: DEV_WORKSPACE_ID,
  lane: "gtm",
  title: "Saved answer",
  blocks: [textBlock],
};

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
  const { resetMemoryStores } = await import("@/lib/workspace/memory-backend");
  resetMemoryStores();
});

describe("GET /api/workspace/artifacts", () => {
  it("400s an invalid request before touching authorization", async () => {
    const { GET } = await loadRoute();
    for (const query of ["", "?workspaceId=nope"]) {
      const res = await GET(get(query));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("403s a workspace the caller cannot access", async () => {
    const { GET } = await loadRoute();
    const res = await GET(get(`?workspaceId=${OTHER_WORKSPACE_ID}`));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("returns an empty list, newest first, for an authorized workspace", async () => {
    const { GET, POST } = await loadRoute();
    const empty = await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}`));
    expect(empty.status).toBe(200);
    expect(empty.headers.get("content-type")).toContain("application/json");
    expect(await empty.json()).toEqual({ artifacts: [] });

    await POST(post({ ...validBody, title: "First" }));
    await POST(post({ ...validBody, title: "Second", lane: "seo" }));
    const body = (await (await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}`))).json()) as {
      artifacts: { title: string; lane: string }[];
    };
    expect(body.artifacts.map((a) => a.title)).toEqual(["Second", "First"]);
  });
});

describe("POST /api/workspace/artifacts", () => {
  it("400s invalid bodies: bad lane, empty title, no blocks, unknown block type", async () => {
    const { POST } = await loadRoute();
    const invalid = [
      { ...validBody, lane: "nope" },
      { ...validBody, title: "   " },
      { ...validBody, title: "x".repeat(201) },
      { ...validBody, blocks: [] },
      { ...validBody, blocks: [{ type: "unknown", text: "x" }] },
    ];
    for (const body of invalid) {
      const res = await POST(post(body));
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("403s a workspace the caller cannot access", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post({ ...validBody, workspaceId: OTHER_WORKSPACE_ID }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("201s a saved artifact in the pinned shape", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post(validBody));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { artifact: Record<string, unknown> };
    expect(Object.keys(body.artifact).sort()).toEqual(
      ["blocks", "createdAt", "id", "lane", "title"].sort(),
    );
    expect(body.artifact.lane).toBe("gtm");
    expect(body.artifact.title).toBe("Saved answer");
    expect(Number.isNaN(Date.parse(String(body.artifact.createdAt)))).toBe(false);
    expect(body.artifact.blocks).toEqual([textBlock]);
  });

  it("409s at the baseline cap of 200 saved items", async () => {
    const { POST } = await loadRoute();
    for (let i = 0; i < 200; i += 1) {
      expect((await POST(post({ ...validBody, title: `item ${i}` }))).status).toBe(201);
    }
    const res = await POST(post({ ...validBody, title: "one too many" }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("limit_reached");
    expect(body.message).toContain("200");
  });
});

describe("DELETE /api/workspace/artifacts/[id]", () => {
  async function loadDeleteRoute() {
    return await import("@/app/api/workspace/artifacts/[id]/route");
  }

  const del = (id: string, query: string) =>
    new Request(`https://vantage.test/api/workspace/artifacts/${id}${query}`, {
      method: "DELETE",
    });

  it("400s invalid id or workspaceId before authorization", async () => {
    const { DELETE } = await loadDeleteRoute();
    const badId = await DELETE(del("not-a-uuid", `?workspaceId=${DEV_WORKSPACE_ID}`), {
      params: Promise.resolve({ id: "not-a-uuid" }),
    });
    expect(badId.status).toBe(400);
    expect(await badId.json()).toEqual({ error: "invalid_request" });

    const badWs = await DELETE(del(DEV_WORKSPACE_ID, "?workspaceId=bad"), {
      params: Promise.resolve({ id: DEV_WORKSPACE_ID }),
    });
    expect(badWs.status).toBe(400);
    expect(await badWs.json()).toEqual({ error: "invalid_request" });
  });

  it("403s a workspace the caller cannot access", async () => {
    const { DELETE } = await loadDeleteRoute();
    const res = await DELETE(del(DEV_WORKSPACE_ID, `?workspaceId=${OTHER_WORKSPACE_ID}`), {
      params: Promise.resolve({ id: DEV_WORKSPACE_ID }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("404s when the artifact does not exist in the workspace, and 204s on delete", async () => {
    const { POST, GET } = await loadRoute();
    const { DELETE } = await loadDeleteRoute();

    const missingId = "00000000-0000-4000-8000-000000000099";
    const missing = await DELETE(del(missingId, `?workspaceId=${DEV_WORKSPACE_ID}`), {
      params: Promise.resolve({ id: missingId }),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });

    const created = (await (await POST(post(validBody))).json()) as {
      artifact: { id: string };
    };
    const deleted = await DELETE(
      del(created.artifact.id, `?workspaceId=${DEV_WORKSPACE_ID}`),
      { params: Promise.resolve({ id: created.artifact.id }) },
    );
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe("");

    const after = (await (await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}`))).json()) as {
      artifacts: unknown[];
    };
    expect(after.artifacts).toEqual([]);
  });
});

