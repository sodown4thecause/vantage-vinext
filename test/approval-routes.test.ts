import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PaidCall } from "@/lib/providers/paid-call";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

async function loadRoute() {
  return await import("@/app/api/workspace/approvals/route");
}
async function loadDecide() {
  return await import("@/app/api/workspace/approvals/[id]/route");
}

const get = (query: string) =>
  new Request(`https://vantage.test/api/workspace/approvals${query}`);

const post = (id: string, body: unknown) =>
  new Request(`https://vantage.test/api/workspace/approvals/${id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const call = (workspaceId: string, sourceKey = "forums"): PaidCall => ({
  context: { workspaceId, sourceKey },
  provider: "firecrawl",
  action: "search",
  estimateUsd: 0.02,
});

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
  const { resetMemoryApprovalsStore } = await import("@/lib/approvals/memory-service");
  resetMemoryApprovalsStore();
});

describe("GET /api/workspace/approvals", () => {
  it("404s an invalid request before touching authorization", async () => {
    const { GET } = await loadRoute();
    for (const query of ["", "?workspaceId=nope"]) {
      const res = await GET(get(query));
      expect(res.status).toBe(404);
    }
  });

  it("403s a workspace the caller cannot access", async () => {
    const { GET } = await loadRoute();
    const res = await GET(get(`?workspaceId=${OTHER_WORKSPACE_ID}`));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("returns an empty list for an authorized workspace", async () => {
    const { GET } = await loadRoute();
    const res = await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ approvals: [] });
  });

  it("returns seeded approvals with the card-relevant shape", async () => {
    const { getMemoryApprovalStore } = await import("@/lib/approvals/memory-service");
    const { requestApproval } = await import("@/lib/agents/approvals");
    const store = getMemoryApprovalStore();
    requestApproval(store, call(DEV_WORKSPACE_ID));
    const { GET } = await loadRoute();
    const res = await GET(get(`?workspaceId=${DEV_WORKSPACE_ID}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { approvals: { id: string; status: string; provider: string }[] };
    expect(body.approvals).toHaveLength(1);
    expect(body.approvals[0].status).toBe("pending");
    expect(body.approvals[0].provider).toBe("firecrawl");
  });
});


describe("POST /api/workspace/approvals/[id]", () => {
  it("400s an invalid body", async () => {
    const { POST } = await loadDecide();
    const res = await POST(post("some-id", { workspaceId: DEV_WORKSPACE_ID, decision: "nope" }), { params: Promise.resolve({ id: "some-id" }) });
    expect(res.status).toBe(400);
  });

  it("400s an invalid workspaceId", async () => {
    const { POST } = await loadDecide();
    const res = await POST(post("some-id", { workspaceId: "nope", decision: "approve" }), { params: Promise.resolve({ id: "some-id" }) });
    expect(res.status).toBe(400);
  });

  it("403s a workspace the caller cannot access", async () => {
    const { POST } = await loadDecide();
    const res = await POST(post("some-id", { workspaceId: OTHER_WORKSPACE_ID, decision: "approve" }), { params: Promise.resolve({ id: "some-id" }) });
    expect(res.status).toBe(403);
  });

  it("404s an unknown approval id", async () => {
    const { POST } = await loadDecide();
    const res = await POST(post("does-not-exist", { workspaceId: DEV_WORKSPACE_ID, decision: "approve" }), { params: Promise.resolve({ id: "does-not-exist" }) });
    expect(res.status).toBe(404);
  });

  it("404s a foreign-workspace approval (cross-tenant)", async () => {
    const { getMemoryApprovalStore } = await import("@/lib/approvals/memory-service");
    const { requestApproval } = await import("@/lib/agents/approvals");
    const store = getMemoryApprovalStore();
    const rec = requestApproval(store, {
      context: { workspaceId: OTHER_WORKSPACE_ID, sourceKey: "forums" },
      provider: "firecrawl",
      action: "search",
      estimateUsd: 0.02,
    });
    const { POST } = await loadDecide();
    const res = await POST(post(rec.id, { workspaceId: DEV_WORKSPACE_ID, decision: "approve" }), { params: Promise.resolve({ id: rec.id }) });
    expect(res.status).toBe(404);
  });

  it("approves a pending approval and records the actor", async () => {
    const { getMemoryApprovalStore } = await import("@/lib/approvals/memory-service");
    const { requestApproval } = await import("@/lib/agents/approvals");
    const store = getMemoryApprovalStore();
    const rec = requestApproval(store, {
      context: { workspaceId: DEV_WORKSPACE_ID, sourceKey: "forums" },
      provider: "firecrawl",
      action: "search",
      estimateUsd: 0.02,
    });
    const { POST } = await loadDecide();
    const res = await POST(post(rec.id, { workspaceId: DEV_WORKSPACE_ID, decision: "approve" }), { params: Promise.resolve({ id: rec.id }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { approval: { status: string; actor: string } };
    expect(body.approval.status).toBe("approved");
    expect(body.approval.actor).toBe("dev-user");
  });

  it("denies a pending approval", async () => {
    const { getMemoryApprovalStore } = await import("@/lib/approvals/memory-service");
    const { requestApproval } = await import("@/lib/agents/approvals");
    const store = getMemoryApprovalStore();
    const rec = requestApproval(store, {
      context: { workspaceId: DEV_WORKSPACE_ID, sourceKey: "forums" },
      provider: "firecrawl",
      action: "search",
      estimateUsd: 0.02,
    });
    const { POST } = await loadDecide();
    const res = await POST(post(rec.id, { workspaceId: DEV_WORKSPACE_ID, decision: "deny" }), { params: Promise.resolve({ id: rec.id }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { approval: { status: string } };
    expect(body.approval.status).toBe("denied");
  });

  it("returns 409 when re-deciding a consumed approval", async () => {
    const { getMemoryApprovalStore } = await import("@/lib/approvals/memory-service");
    const { requestApproval, createDurableApprovalGate } = await import("@/lib/agents/approvals");
    const store = getMemoryApprovalStore();
    const rec = requestApproval(store, {
      context: { workspaceId: DEV_WORKSPACE_ID, sourceKey: "forums" },
      provider: "firecrawl",
      action: "search",
      estimateUsd: 0.02,
    });
    const service = (await import("@/lib/approvals/service")).getApprovalsService();
    await service.decide(DEV_WORKSPACE_ID, rec.id, "approve", "dev-user");
    const gate = createDurableApprovalGate({ store, operationId: "op-1" });
    await gate(
      {
        context: { workspaceId: DEV_WORKSPACE_ID, sourceKey: "forums" },
        provider: "firecrawl",
        action: "search",
        estimateUsd: 0.02,
      },
      async () => ({ value: "ok" }),
    );
    const { POST } = await loadDecide();
    const res = await POST(post(rec.id, { workspaceId: DEV_WORKSPACE_ID, decision: "deny" }), { params: Promise.resolve({ id: rec.id }) });
    expect(res.status).toBe(409);
  });
});

