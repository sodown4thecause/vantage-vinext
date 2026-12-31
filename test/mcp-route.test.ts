import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeWithDb } from "./helpers/db";
import { inArray } from "drizzle-orm";

import { DELETE, GET, POST } from "@/app/api/mcp/route";
import {
  AGENT_DRAFT_SCOPE,
  AGENT_READ_SCOPE,
  AGENT_SEARCH_CONSOLE_SCOPE,
  agentOrigin,
  agentTokenPepper,
  type AgentScope,
} from "@/lib/agent/config";
import { hashSecret } from "@/lib/agent/crypto";
import { drizzleAgentStore } from "@/lib/agent/oauth/store";
import { getDb } from "@/lib/db/client";
import { oauthTokens } from "@/lib/db/schema";

const ORIGIN = "http://localhost:3000";
const accessTokens: string[] = [];

/** A live access token, stored exactly as the token endpoint would store it. */
async function issueAccessToken(
  scopes: AgentScope[] = [AGENT_READ_SCOPE, AGENT_DRAFT_SCOPE],
) {
  const token = `vat_${crypto.randomUUID()}`;
  accessTokens.push(token);
  await drizzleAgentStore().createToken({
    tokenHash: await hashSecret(token, agentTokenPepper()),
    kind: "access",
    clientId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    scopes,
    audience: agentOrigin(),
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  return token;
}

function call(body: unknown, token?: string, headers: Record<string, string> = {}) {
  return POST(
    new Request(`${ORIGIN}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  process.env.AGENT_REGISTRATION_ENABLED = "true";
});

afterEach(() => {
  process.env.AGENT_REGISTRATION_ENABLED = "false";
});

afterAll(async () => {
  if (accessTokens.length === 0) return;
  const hashes = await Promise.all(
    accessTokens.map((token) => hashSecret(token, agentTokenPepper())),
  );
  await getDb().delete(oauthTokens).where(inArray(oauthTokens.tokenHash, hashes));
});

describeWithDb("POST /api/mcp", () => {
  it("challenges without a bearer and points at the resource metadata", async () => {
    const res = await call({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource"',
    );
  });

  it("rejects a token that was never issued", async () => {
    const res = await call(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      "vat_made_up",
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: "invalid_token" });
  });

  it("answers initialize and lists every tool to a token with every scope", async () => {
    const token = await issueAccessToken([AGENT_READ_SCOPE, AGENT_DRAFT_SCOPE, AGENT_SEARCH_CONSOLE_SCOPE]);

    const init = await call(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {} },
      },
      token,
    );
    expect(init.status).toBe(200);
    const initBody = (await init.json()) as {
      result: { serverInfo: { name: string } };
    };
    expect(initBody.result.serverInfo.name).toBe("vantage");

    const list = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" }, token);
    const names = (
      (await list.json()) as { result: { tools: Array<{ name: string }> } }
    ).result.tools.map((tool) => tool.name);
    expect(names.sort()).toEqual([
      "draft_reply",
      "get_workspace_context",
      "gsc_performance",
      "list_gsc_properties",
      "list_saved_artifacts",
      "render-ui",
      "search_evidence",
    ]);
  });

  it("lists only the tools a read-only token may call", async () => {
    const token = await issueAccessToken([AGENT_READ_SCOPE]);
    const list = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" }, token);
    const names = (
      (await list.json()) as { result: { tools: Array<{ name: string }> } }
    ).result.tools.map((tool) => tool.name);
    expect(names).toContain("search_evidence");
    expect(names).not.toContain("draft_reply");
    expect(names).not.toContain("list_gsc_properties");
    expect(names).not.toContain("gsc_performance");
  });

  it("rejects an unsupported protocol version and a malformed body", async () => {
    const token = await issueAccessToken();
    const version = await call(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      token,
      { "mcp-protocol-version": "1999-01-01" },
    );
    expect(version.status).toBe(400);

    const malformed = await call("{not json", token);
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { error: { code: number } }).error.code).toBe(
      -32700,
    );
  });

  it("answers a notification with 202", async () => {
    const token = await issueAccessToken();
    const res = await call(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      token,
    );
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });
});

describe("other methods", () => {
  it("refuses GET and DELETE and hides itself when the gate is closed", async () => {
    expect((await GET()).status).toBe(405);
    expect((await DELETE()).status).toBe(405);

    process.env.AGENT_REGISTRATION_ENABLED = "false";
    expect((await GET()).status).toBe(404);
    const res = await call({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(res.status).toBe(404);
  });
});
