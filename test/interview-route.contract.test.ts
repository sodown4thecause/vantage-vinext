import { beforeEach, describe, expect, it, vi } from "vitest";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

/**
 * Contract for POST /api/workspace/interview, pinned in
 * test/fixtures/parity/contracts.json (workspace-interview). Workspace member
 * auth; 400/403/404/409 on invalid state; 200 application/json with
 * { conversationId, complete, message? }.
 */
async function loadRoute() {
  return await import("@/app/api/workspace/interview/route");
}

function post(body: unknown) {
  return new Request("https://vantage.test/api/workspace/interview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
  try {
    const mod = await import("@/lib/interview/memory-store");
    mod.resetMemoryInterviewStore?.();
  } catch {
    /* store may not exist yet */
  }
});

describe("POST /api/workspace/interview", () => {
  it("400s invalid bodies: missing workspaceId, bad uuid, no answer/confirm, both answer+confirm", async () => {
    const { POST } = await loadRoute();
    const invalid = [
      {},
      { workspaceId: "nope", answer: "hi" },
      { workspaceId: DEV_WORKSPACE_ID },
      { workspaceId: DEV_WORKSPACE_ID, answer: "hi", confirm: { productDescription: "x" } },
      { workspaceId: DEV_WORKSPACE_ID, conversationId: "nope", answer: "hi" },
    ];
    for (const body of invalid) {
      const res = await POST(post(body));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("403s a workspace the caller cannot access", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post({ workspaceId: OTHER_WORKSPACE_ID, answer: "https://example.com" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("404s when conversationId does not exist in the workspace", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post({
      workspaceId: DEV_WORKSPACE_ID,
      conversationId: "00000000-0000-4000-8000-000000000099",
      answer: "hi",
    }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("returns the pinned 200 shape for a new interview turn", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post({ workspaceId: DEV_WORKSPACE_ID, answer: "https://example.com" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as Record<string, unknown>;
    expect(typeof body.conversationId).toBe("string");
    expect(body.conversationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof body.complete).toBe("boolean");
    if ("message" in body && body.message !== undefined) {
      expect(typeof body.message).toBe("string");
    }
  });

  it("409s when the interview is already complete", async () => {
    const { POST } = await loadRoute();
    // Complete the interview by confirming a full draft in memory store's simple flow.
    // The minimal implementation completes on a confirm that carries all required fields.
    const first = await POST(post({ workspaceId: DEV_WORKSPACE_ID, answer: "https://example.com" }));
    const { conversationId } = (await first.json()) as { conversationId: string };
    const complete = await POST(post({
      workspaceId: DEV_WORKSPACE_ID,
      conversationId,
      confirm: {
        productDescription: "A developer GTM tool",
        targetCustomer: "Developer tool founders",
        competitors: "Common Room, Syften",
        communities: "HN, Reddit",
        keywords: "developer marketing",
      },
    }));
    expect(complete.status).toBe(200);
    expect(((await complete.json()) as { complete: boolean }).complete).toBe(true);

    const again = await POST(post({ workspaceId: DEV_WORKSPACE_ID, conversationId, answer: "more" }));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "already_complete" });
  });
});
