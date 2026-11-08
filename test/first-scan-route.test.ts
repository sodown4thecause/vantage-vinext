import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

/**
 * Contract for GET/POST /api/workspace/first-scan, pinned in
 * test/fixtures/parity/contracts.json from the OpenNext baseline
 * (sodown4thecause/vantage@71c667a). Unauthorized requests are 404 so the route
 * does not leak whether a workspace exists.
 */
async function loadRoute() {
  return await import("@/app/api/workspace/first-scan/route");
}

function get(query: string) {
  return new Request(`https://vantage.test/api/workspace/first-scan${query}`);
}

function post(body: unknown) {
  return new Request("https://vantage.test/api/workspace/first-scan", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  process.env.VANTAGE_SCAN_BACKEND = "memory";
  vi.resetModules();
  const { resetMemoryScanStore } = await import("@/lib/scan/memory-repository");
  resetMemoryScanStore();
});

describe("GET /api/workspace/first-scan", () => {
  it("returns the pinned status shape for an authorized workspace", async () => {
    const { GET } = await loadRoute();
    const res = await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, any>;
    expect(Object.keys(body).sort()).toEqual(
      ["nextScanAt", "reason", "run", "scanHealth", "timeZone"].sort(),
    );
    expect(Number.isNaN(Date.parse(body.nextScanAt))).toBe(false);
    expect(typeof body.timeZone).toBe("string");
    expect(typeof body.reason).toBe("string");
  });

  it("404s for an unknown workspace and for a missing/invalid id", async () => {
    const { GET } = await loadRoute();
    expect((await GET(get(`?workspaceId=${OTHER_WORKSPACE_ID}`))).status).toBe(404);
    expect((await GET(get(""))).status).toBe(404);
    expect((await GET(get("?workspaceId=not-a-uuid"))).status).toBe(404);
  });

  it("reports the queued run after a scan is started", async () => {
    const { GET, POST } = await loadRoute();
    await POST(post({ workspaceId: DEV_WORKSPACE_ID }));
    const body = (await (
      await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}`))
    ).json()) as Record<string, any>;
    expect(body.run.status).toBe("queued");
    expect(typeof body.run.costUsd).toBe("string");
  });
});

describe("POST /api/workspace/first-scan", () => {
  it("starts a first scan with 202 and a status envelope", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post({ workspaceId: DEV_WORKSPACE_ID }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ status: "queued" });
  });

  it("404s for an unknown workspace and for an invalid body", async () => {
    const { POST } = await loadRoute();
    expect((await POST(post({ workspaceId: OTHER_WORKSPACE_ID }))).status).toBe(404);
    expect((await POST(post({}))).status).toBe(404);
    expect((await POST(post({ workspaceId: "nope" }))).status).toBe(404);
  });

  it("does not restart a scan that is already running", async () => {
    const { POST } = await loadRoute();
    await POST(post({ workspaceId: DEV_WORKSPACE_ID }));
    const second = await POST(post({ workspaceId: DEV_WORKSPACE_ID }));
    expect(second.status).toBe(202);
    expect(await second.json()).toEqual({ status: "queued" });
  });
});
