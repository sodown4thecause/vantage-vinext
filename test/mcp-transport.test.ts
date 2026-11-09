import { describe, expect, it } from "vitest";

import { AGENT_DRAFT_SCOPE, AGENT_READ_SCOPE } from "@/lib/agent/config";
import { authenticateMcpRequest, resourceMetadataUrl } from "@/lib/agent/mcp/auth";
import {
  MCP_LATEST_PROTOCOL_VERSION,
  handleMcpMessage,
  type McpContext,
  type McpTool,
} from "@/lib/agent/mcp/protocol";
import type { AgentStore, TokenRecord } from "@/lib/agent/oauth/store";

const PEPPER = "test-pepper";
const ORIGIN = "http://localhost:3000";

const tools: McpTool[] = [
  {
    name: "get_workspace_context",
    title: "Workspace context",
    description: "Read the workspace context.",
    inputSchema: { type: "object", properties: {} },
    requiredScope: AGENT_READ_SCOPE,
    async run() {
      return { configured: false };
    },
  },
  {
    name: "draft_reply",
    title: "Draft a reply",
    description: "Draft a reply. Nothing is sent.",
    inputSchema: { type: "object", properties: {} },
    requiredScope: AGENT_DRAFT_SCOPE,
    async run() {
      return { text: "hi" };
    },
  },
  {
    name: "explodes",
    title: "Explodes",
    description: "Always fails.",
    inputSchema: { type: "object", properties: {} },
    requiredScope: AGENT_READ_SCOPE,
    async run() {
      throw new Error("kaboom");
    },
  },
];

const ctx: McpContext = {
  workspaceId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  scopes: [AGENT_READ_SCOPE],
};

const message = (body: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id: 1,
  ...body,
});

describe("handleMcpMessage", () => {
  it("negotiates the protocol version and names the server", async () => {
    const { status, body } = await handleMcpMessage(
      message({
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {} },
      }),
      ctx,
      tools,
    );
    expect(status).toBe(200);
    const result = (body as { result: Record<string, unknown> }).result;
    expect(result.protocolVersion).toBe("2025-06-18");
    expect((result.serverInfo as { name: string }).name).toBe("vantage");
  });

  it("falls back to the latest version when the client asks for one we do not know", async () => {
    const { body } = await handleMcpMessage(
      message({ method: "initialize", params: { protocolVersion: "1999-01-01" } }),
      ctx,
      tools,
    );
    expect((body as { result: { protocolVersion: string } }).result.protocolVersion).toBe(
      MCP_LATEST_PROTOCOL_VERSION,
    );
  });

  it("lists only the tools the credential's scopes allow", async () => {
    const { body } = await handleMcpMessage(
      message({ method: "tools/list" }),
      ctx,
      tools,
    );
    const names = (body as { result: { tools: Array<{ name: string }> } }).result.tools.map(
      (tool) => tool.name,
    );
    expect(names.sort()).toEqual(["explodes", "get_workspace_context"]);

    const withDraft = await handleMcpMessage(
      message({ method: "tools/list" }),
      { ...ctx, scopes: [AGENT_READ_SCOPE, AGENT_DRAFT_SCOPE] },
      tools,
    );
    expect(
      (withDraft.body as { result: { tools: unknown[] } }).result.tools,
    ).toHaveLength(3);
  });

  it("answers a notification with 202 and no body", async () => {
    const { status, body } = await handleMcpMessage(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      ctx,
      tools,
    );
    expect(status).toBe(202);
    expect(body).toBeUndefined();
  });

  it("rejects malformed and unknown requests", async () => {
    expect(
      (await handleMcpMessage("nope", ctx, tools)).body,
    ).toMatchObject({ error: { code: -32600 } });
    expect(
      (await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/nope" }, ctx, tools))
        .body,
    ).toMatchObject({ error: { code: -32601 } });
  });

  it("refuses a tool call outside the credential's scope without running it", async () => {
    const { body } = await handleMcpMessage(
      message({ method: "tools/call", params: { name: "draft_reply", arguments: {} } }),
      ctx,
      tools,
    );
    expect((body as { error: { message: string } }).error.message).toContain(
      AGENT_DRAFT_SCOPE,
    );
  });

  it("returns structured content for a successful call", async () => {
    const { body } = await handleMcpMessage(
      message({
        method: "tools/call",
        params: { name: "get_workspace_context", arguments: {} },
      }),
      ctx,
      tools,
    );
    const result = (body as {
      result: { structuredContent: unknown; isError: boolean };
    }).result;
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({ configured: false });
  });

  it("reports a throwing tool in band, with a generic message", async () => {
    const { body } = await handleMcpMessage(
      message({ method: "tools/call", params: { name: "explodes", arguments: {} } }),
      ctx,
      tools,
    );
    const result = (body as {
      result: { content: Array<{ text: string }>; isError: boolean };
    }).result;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).not.toContain("kaboom");
  });

  it("reports an unknown tool name", async () => {
    const { body } = await handleMcpMessage(
      message({ method: "tools/call", params: { name: "nope" } }),
      ctx,
      tools,
    );
    expect((body as { error: { code: number } }).error.code).toBe(-32602);
  });
});

function storeWith(record: (hash: string) => TokenRecord | null): AgentStore {
  return {
    async getClient() {
      return null;
    },
    async createClient() {},
    async touchClient() {},
    async createAuthorizationCode() {},
    async consumeAuthorizationCode() {
      return null;
    },
    async createToken() {},
    async findToken(hash) {
      return record(hash);
    },
    async revokeToken() {
      return false;
    },
    async revokeTokenFamily() {
      return 0;
    },
    async audit() {},
  };
}

function liveToken(): TokenRecord {
  return {
    kind: "access",
    clientId: "client-1",
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    scopes: [AGENT_READ_SCOPE],
    audience: ORIGIN,
    expiresAt: new Date(Date.now() + 60_000),
    revokedAt: null,
    rotatedFrom: null,
  };
}

describe("authenticateMcpRequest", () => {
  const store = storeWith(() => liveToken());

  it("challenges a request with no bearer, pointing at the resource metadata", async () => {
    const result = await authenticateMcpRequest(
      new Request(`${ORIGIN}/api/mcp`, { method: "POST" }),
      store,
      { pepper: PEPPER, origin: ORIGIN, now: new Date() },
    );
    expect(result).toMatchObject({ ok: false, status: 401 });
    if (result.ok) return;
    expect(result.challenge).toContain(
      `resource_metadata="${resourceMetadataUrl(ORIGIN)}"`,
    );
  });

  it("accepts a live access token", async () => {
    const result = await authenticateMcpRequest(
      new Request(`${ORIGIN}/api/mcp`, {
        method: "POST",
        headers: { authorization: "Bearer vat_live" },
      }),
      store,
      { pepper: PEPPER, origin: ORIGIN, now: new Date() },
    );
    expect(result).toMatchObject({ ok: true });
  });

  it("rejects a revoked, expired or non-access token", async () => {
    const cases: TokenRecord[] = [
      { ...liveToken(), revokedAt: new Date() },
      { ...liveToken(), expiresAt: new Date(Date.now() - 1_000) },
      { ...liveToken(), kind: "refresh" },
    ];
    for (const token of cases) {
      const result = await authenticateMcpRequest(
        new Request(`${ORIGIN}/api/mcp`, {
          method: "POST",
          headers: { authorization: "Bearer vat_x" },
        }),
        storeWith(() => token),
        { pepper: PEPPER, origin: ORIGIN, now: new Date() },
      );
      expect(result).toMatchObject({ ok: false, status: 401 });
      if (!result.ok) expect(result.body.error).toBe("invalid_token");
    }
  });

  it("fails closed when no pepper is configured", async () => {
    const result = await authenticateMcpRequest(
      new Request(`${ORIGIN}/api/mcp`, { method: "POST" }),
      store,
      { pepper: "", origin: ORIGIN, now: new Date() },
    );
    expect(result).toMatchObject({ ok: false, status: 503 });
  });
});
