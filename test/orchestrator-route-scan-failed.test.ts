import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

// The scan service fails closed (e.g. no backend configured): the route must
// surface 503 with the scan status instead of pretending the workflow started.
vi.mock("@/lib/scan", () => ({
  getScanService: () => ({
    startFirstScan: async () => ({ status: "failed" }),
  }),
}));

async function loadRoute() {
  return await import("@/app/api/workspace/orchestrator/route");
}

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
});

describe("POST /api/workspace/orchestrator (scan start fails)", () => {
  it("503s when the first scan cannot start", async () => {
    const { POST } = await loadRoute();
    const res = await POST(
      new Request("https://vantage.test/api/workspace/orchestrator", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: DEV_WORKSPACE_ID, workflow: "gtm" }),
      }),
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { ok?: boolean; scan?: { status?: string } };
    expect(body.ok).toBe(true);
    expect(body.scan?.status).toBe("failed");
  });
});
