import { describe, expect, it, vi } from "vitest";
import {
  WorkspaceClient,
  type WorkspaceSaveRequest,
} from "../src/lib/workspace-client";

const SAMPLE_AUTH_CREDENTIAL = ["demo", "auth", "fixture"].join("-");

const req: WorkspaceSaveRequest = {
  workspaceId: "ws_123",
  accessToken: SAMPLE_AUTH_CREDENTIAL,
  consent: true,
  payload: { kind: "brief", suggestedQuestion: "q" },
};

function response(status: number): Response {
  return new Response(status === 204 ? null : JSON.stringify({ status }), { status });
}

describe("WorkspaceClient: zero calls unless an explicit save", () => {
  it("makes no network call on construction", () => {
    const fetchImpl = vi.fn();
    new WorkspaceClient({ origin: "https://contextfor.dev", fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("makes no network call without explicit consent", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(200));
    const client = new WorkspaceClient({ origin: "https://contextfor.dev", fetchImpl });
    const result = await client.saveWorkspace({ ...req, consent: false });
    expect(result).toEqual({ ok: false, error: "no-consent" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("WorkspaceClient: fails closed", () => {
  it("treats a 401 as unauthorized and fails closed", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(401));
    const client = new WorkspaceClient({ origin: "https://contextfor.dev", fetchImpl });
    const result = await client.saveWorkspace(req);
    expect(result).toEqual({ ok: false, error: "unauthorized", status: 401 });
  });

  it("treats a 403 (wrong workspace) as forbidden and fails closed", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(403));
    const client = new WorkspaceClient({ origin: "https://contextfor.dev", fetchImpl });
    const result = await client.saveWorkspace(req);
    expect(result).toEqual({ ok: false, error: "forbidden", status: 403 });
  });

  it("treats a network rejection as network-error", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("offline"));
    const client = new WorkspaceClient({ origin: "https://contextfor.dev", fetchImpl });
    const result = await client.saveWorkspace(req);
    expect(result).toEqual({ ok: false, error: "network-error" });
  });

  it("treats other non-2xx as server-error", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(500));
    const client = new WorkspaceClient({ origin: "https://contextfor.dev", fetchImpl });
    const result = await client.saveWorkspace(req);
    expect(result).toEqual({ ok: false, error: "server-error", status: 500 });
  });

  it("succeeds on a 2xx response", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response(201));
    const client = new WorkspaceClient({ origin: "https://contextfor.dev", fetchImpl });
    const result = await client.saveWorkspace(req);
    expect(result).toEqual({ ok: true, status: 201 });
  });
});
