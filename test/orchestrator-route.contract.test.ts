import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

/**
 * Contract for POST /api/workspace/orchestrator — the entry point the three
 * composer chips call. Workspace-member auth; 400 invalid_request on bad
 * bodies (including the old lane words "seo"/"geo", which are NOT workflow
 * keys); 403 forbidden; 202 dispatched with the scan actually started; 200
 * pending_specialist with an honest note for workflows whose specialists are
 * not wired yet.
 */
async function loadRoute() {
  return await import("@/app/api/workspace/orchestrator/route");
}

function post(body: unknown) {
  return new Request("https://vantage.test/api/workspace/orchestrator", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
  const { resetMemoryScanStore } = await import("@/lib/scan/memory-repository");
  resetMemoryScanStore();
});

describe("POST /api/workspace/orchestrator", () => {
  it("400s invalid bodies: missing fields, bad uuid, unknown or lane-word workflow keys", async () => {
    const { POST } = await loadRoute();
    const invalid = [
      {},
      { workflow: "gtm" },
      { workspaceId: "nope", workflow: "gtm" },
      { workspaceId: DEV_WORKSPACE_ID },
      { workspaceId: DEV_WORKSPACE_ID, workflow: "vibes" },
      { workspaceId: DEV_WORKSPACE_ID, workflow: "seo" },
      { workspaceId: DEV_WORKSPACE_ID, workflow: "geo" },
    ];
    for (const body of invalid) {
      const res = await POST(post(body));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("403s a workspace the caller cannot access", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post({ workspaceId: OTHER_WORKSPACE_ID, workflow: "gtm" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("202s the live GTM workflow and actually starts the first scan", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post({ workspaceId: DEV_WORKSPACE_ID, workflow: "gtm" }));
    expect(res.status).toBe(202);
    const body = (await res.json()) as {
      ok: boolean;
      workflow: string;
      outcome: string;
      action?: string;
      scan?: { status: string };
    };
    expect(body).toMatchObject({
      ok: true,
      workflow: "gtm",
      outcome: "dispatched",
      action: "first-scan",
    });
    expect(typeof body.scan?.status).toBe("string");
    // The dispatch is real: the scan run exists in the scan service.
    const { getScanService } = await import("@/lib/scan");
    const status = await getScanService().getFirstScanStatus(DEV_WORKSPACE_ID);
    expect(status.run?.status).toBe("queued");
  });

  it.each(["visibility", "content"] as const)(
    "200s %s with an honest pending note and starts no scan",
    async (workflow) => {
      const { POST } = await loadRoute();
      const res = await POST(post({ workspaceId: DEV_WORKSPACE_ID, workflow }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        workflow: string;
        outcome: string;
        note?: string;
      };
      expect(body).toMatchObject({ ok: true, workflow, outcome: "pending_specialist" });
      expect(typeof body.note).toBe("string");
      expect((body.note ?? "").length).toBeGreaterThan(0);
      const { getScanService } = await import("@/lib/scan");
      expect((await getScanService().getFirstScanStatus(DEV_WORKSPACE_ID)).run).toBeNull();
    },
  );
});
