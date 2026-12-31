/**
 * Agent Auth (@better-auth/agent-auth) for Vantage: an agent registers with an
 * Ed25519 key, a signed-in human approves each capability, and the agent then
 * runs the same read and draft tools the MCP route serves. Off unless
 * AGENT_AUTH_ENABLED=on. Choices and limits: docs/agent-auth.md.
 */
import { agentAuth, agentError, AGENT_AUTH_ERROR_CODES as CODES } from "@better-auth/agent-auth";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";

import { AGENT_DRAFT_SCOPE, AGENT_READ_SCOPE, AGENT_SEARCH_CONSOLE_SCOPE } from "@/lib/agent/config";
import type { McpTool } from "@/lib/agent/mcp/protocol";
import { agentTools } from "@/lib/agent/mcp/tools";
import { drizzleAgentStore } from "@/lib/agent/oauth/store";
import { isInvitedEmail, isInviteRequired } from "./invite";
import { ensureWorkspaceForUser } from "./workspace";

export const AGENT_AUTH_LIMITS = {
  /** Sliding idle timeout. An expired agent keeps its key but loses every grant. */
  sessionTtlSeconds: 30 * 60,
  maxLifetimeSeconds: 8 * 60 * 60,
  absoluteLifetimeSeconds: 30 * 24 * 60 * 60,
  maxAgentsPerUser: 10,
  jwtMaxAgeSeconds: 60,
  /** Approving needs a sign-in newer than this. */
  freshSessionSeconds: 5 * 60,
} as const;

export function agentAuthEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.AGENT_AUTH_ENABLED?.trim() === "on";
}

export function isAllowedEmail(email: string): boolean {
  const required = isInviteRequired(process.env.INVITE_REQUIRED);
  return isInvitedEmail(email, process.env.SIGNUP_ALLOWLIST, required);
}

const ALLOWED_SCOPES: ReadonlySet<string> = new Set([AGENT_READ_SCOPE, AGENT_DRAFT_SCOPE, AGENT_SEARCH_CONSOLE_SCOPE]);
const allowedTools = (tools: McpTool[]) => tools.filter((tool) => ALLOWED_SCOPES.has(tool.requiredScope));

export function capabilitiesFromTools(tools: McpTool[]) {
  return allowedTools(tools).map((tool) => ({
    name: tool.name,
    description: tool.description,
    input: tool.inputSchema,
  }));
}

/**
 * Plugin endpoints that stay reachable. Everything else is removed: granting
 * without the user code, pre-authorised hosts, host account switching, claiming,
 * batch execution, introspection and the raw session (it returns the user row).
 */
const ENDPOINTS = [
  "getAgentConfiguration",
  "listCapabilities",
  "describeCapability",
  "executeCapability",
  "register",
  "requestCapability",
  "agentStatus",
  "rotateKey",
  "reactivateAgent",
  "deviceCode",
  "approveCapability",
  "listAgents",
  "revokeAgent",
  "revokeCapability",
  "revokeHost",
] as const;

type Row = Record<string, any>;
type Adapter = {
  findOne(input: { model: string; where: Where[] }): Promise<any>;
  findMany(input: { model: string; where: Where[] }): Promise<any[]>;
  create(input: { model: string; data: Row; forceAllowId?: boolean }): Promise<any>;
  update(input: { model: string; where: Where[]; update: Row }): Promise<unknown>;
  deleteMany(input: { model: string; where: Where[] }): Promise<unknown>;
};
type Where = { field: string; value: any; operator?: "lt" };

const invalid = (message: string) => agentError("BAD_REQUEST", CODES.INVALID_REQUEST, message);

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(digest).toString("base64url");
}

/** The same normalisation and hash the plugin stores for a user code. */
function hashUserCode(code: string): Promise<string> {
  const plain = code.replace(/[^A-Z0-9]/gi, "").toUpperCase();
  return sha256(plain.length === 8 ? `${plain.slice(0, 4)}-${plain.slice(4)}` : code.toUpperCase());
}

const unexpired = (row: Row) => new Date(row.expiresAt).getTime() > Date.now();

/**
 * Unverified claims, only used to refuse requests; the plugin verifies
 * signatures. It must read every token the plugin reads, or the checks below
 * are skipped: same prefix rule, TextDecoder (jose's, which drops a byte-order
 * mark), and a JWT we cannot parse is refused.
 */
function bearerClaims(headers: Headers | undefined): Row | null {
  const header = headers?.get("authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "");
  const parts = token.split(".");
  if (token === header || parts.length !== 3) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(Buffer.from(parts[1]!, "base64url")));
    if (claims && typeof claims === "object") return claims;
  } catch {
    // Refused below.
  }
  throw agentError("UNAUTHORIZED", CODES.INVALID_JWT);
}

/**
 * The plugin also accepts whatever the Host header says as an audience, so pin
 * the audience to the configured base URL.
 */
function checkAudience(claims: Row, baseURL: string) {
  const base = baseURL.replace(/\/$/, "");
  const accepted = [new URL(base).origin, base, `${base}/capability/execute`];
  const audience: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.some((value) => accepted.includes(value as string))) {
    throw agentError("UNAUTHORIZED", CODES.INVALID_JWT);
  }
}

async function checkRegistration(body: Row | undefined, claims: Row | null, adapter: Adapter) {
  // Without capabilities an agent on a linked host is active with no approval.
  if (!Array.isArray(body?.capabilities) || body.capabilities.length === 0) {
    throw invalid("Name at least one capability; each needs the user's approval.");
  }
  if (!claims) return;
  if (claims.host_jwks_url || claims.agent_jwks_url) {
    throw invalid("Key URLs are not supported; send the public keys inline.");
  }
  const key = claims.host_public_key as Row | undefined;
  if (!key) return;
  if (key.kty !== "OKP" || key.crv !== "Ed25519") {
    throw agentError("BAD_REQUEST", CODES.UNSUPPORTED_ALGORITHM);
  }
  if (key.kid === undefined) return;
  // The plugin finds a host by `kid` alone, so a copied kid would join someone else's host.
  const sameKid =
    typeof key.kid === "string"
      ? await adapter.findMany({ model: "agentHost", where: [{ field: "kid", value: key.kid }] })
      : null;
  if (!sameKid || sameKid.some((host) => JSON.parse(host.publicKey || "{}").x !== key.x)) {
    throw agentError("BAD_REQUEST", CODES.INVALID_PUBLIC_KEY, "This key id is already in use. Use the key thumbprint.");
  }
}

async function checkApproval(body: Row | undefined, user: { id: string; email: string }, adapter: Adapter) {
  if (!isAllowedEmail(user.email)) {
    throw agentError("FORBIDDEN", CODES.UNAUTHORIZED, "Vantage is invite-only.");
  }
  if (typeof body?.agent_id !== "string" || body.approval_id !== undefined) {
    throw invalid("Send agent_id.");
  }
  const code = typeof body.user_code === "string" ? body.user_code : "";
  const hash = await hashUserCode(code);
  const pending = await adapter.findMany({
    model: "approvalRequest",
    where: [
      { field: "agentId", value: body.agent_id },
      { field: "status", value: "pending" },
    ],
  });
  if (!code || !pending.some((row) => row.userCodeHash === hash && unexpired(row))) {
    throw agentError("FORBIDDEN", CODES.INVALID_USER_CODE);
  }
  // The plugin refuses a good code while an older request of this agent has run out.
  for (const row of pending) {
    if (!unexpired(row)) await adapter.update({ model: "approvalRequest", where: [{ field: "id", value: row.id }], update: { status: "expired" } });
  }
  const agent = await adapter.findOne({ model: "agent", where: [{ field: "id", value: body.agent_id }] });
  if (agent?.status !== "pending" && agent?.status !== "active") {
    throw agentError("FORBIDDEN", CODES.CAPABILITY_REQUEST_ALREADY_RESOLVED);
  }
  // Approving from a second account would move the host and revoke the first owner's agents.
  const host = await adapter.findOne({ model: "agentHost", where: [{ field: "id", value: agent.hostId }] });
  if (host?.userId && host.userId !== user.id) {
    throw agentError("FORBIDDEN", CODES.CAPABILITY_REQUEST_OWNER_MISMATCH);
  }
  if (body.action === "approve" && agent.status === "pending") {
    const active = await adapter.findMany({
      model: "agent",
      where: [
        { field: "userId", value: user.id },
        { field: "status", value: "active" },
      ],
    });
    if (active.filter((row) => row.expiresAt && unexpired(row)).length >= AGENT_AUTH_LIMITS.maxAgentsPerUser) {
      throw agentError("BAD_REQUEST", CODES.AGENT_LIMIT_REACHED);
    }
  }
}

const guard = {
  matcher: (ctx: { path?: string }) => /^\/(agent|capability|host)\//.test(ctx.path ?? ""),
  handler: createAuthMiddleware(async (ctx) => {
    const adapter = ctx.context.adapter as unknown as Adapter;
    const claims = bearerClaims(ctx.headers);
    if (claims) checkAudience(claims, ctx.context.baseURL);
    if (ctx.path === "/agent/register") await checkRegistration(ctx.body, claims, adapter);
    if (ctx.path === "/agent/approve-capability") {
      const session = await getSessionFromCtx(ctx);
      // No session: the endpoint itself answers 401.
      if (session) await checkApproval(ctx.body, session.user, adapter);
    }
  }),
};

/**
 * Replay store in the database, so it holds across Worker instances (the
 * plugin's default is per-instance memory). The primary key makes a second use
 * of a token id fail even when both arrive at once.
 */
export function replayStorage(adapter: Adapter) {
  const model = "agentAuthReplay";
  const find = async (id: string) => adapter.findOne({ model, where: [{ field: "id", value: id }] });
  return {
    async get(key: string) {
      const row = await find(await sha256(key));
      return row && unexpired(row) ? "1" : null;
    },
    async set(key: string, _value: string, ttl: number = AGENT_AUTH_LIMITS.jwtMaxAgeSeconds) {
      const id = await sha256(key);
      await adapter.deleteMany({ model, where: [{ field: "expiresAt", operator: "lt", value: new Date() }] });
      try {
        await adapter.create({ model, data: { id, expiresAt: new Date(Date.now() + ttl * 1000) }, forceAllowId: true });
      } catch (error) {
        if (await find(id)) throw agentError("UNAUTHORIZED", CODES.JWT_REPLAY);
        throw error;
      }
    },
    async delete() {},
  };
}

export type AgentAuthDeps = {
  tools?: () => McpTool[];
  audit?: (entry: { event: string; userId?: string; detail: Row }) => Promise<void>;
};

const AUDITED = new Set(["capability.approved", "capability.denied", "capability.revoked", "agent.revoked", "host.revoked"]);

export function vantageAgentAuth(deps: AgentAuthDeps = {}): BetterAuthPlugin {
  const tools = deps.tools ?? (() => agentTools());
  const audit = deps.audit ?? ((entry) => drizzleAgentStore().audit(entry));

  const plugin = agentAuth({
    providerName: "Vantage",
    providerDescription:
      "Read your Vantage workspace evidence and draft replies for a human to send. Nothing is posted or sent.",
    modes: ["delegated"],
    approvalMethods: ["device_authorization"],
    deviceAuthorizationPage: "/device/capabilities",
    allowedKeyAlgorithms: ["Ed25519"],
    allowDynamicHostRegistration: true,
    defaultHostCapabilities: [],
    jwtMaxAge: AGENT_AUTH_LIMITS.jwtMaxAgeSeconds,
    agentSessionTTL: AGENT_AUTH_LIMITS.sessionTtlSeconds,
    agentMaxLifetime: AGENT_AUTH_LIMITS.maxLifetimeSeconds,
    absoluteLifetime: AGENT_AUTH_LIMITS.absoluteLifetimeSeconds,
    maxAgentsPerUser: AGENT_AUTH_LIMITS.maxAgentsPerUser,
    freshSessionWindow: AGENT_AUTH_LIMITS.freshSessionSeconds,
    trustProxy: false,
    jtiCacheStorage: "secondary-storage",
    jwksCacheStorage: "secondary-storage",
    capabilities: capabilitiesFromTools(tools()),
    async onEvent(event) {
      if (!AUDITED.has(event.type)) return;
      const { type, actorId, agentId, hostId, metadata } = event as Row;
      await audit({ event: `agent_auth.${type}`, userId: actorId, detail: { agentId, hostId, ...metadata } });
    },
    async onExecute({ capability, arguments: args, agentSession }) {
      const tool = allowedTools(tools()).find((candidate) => candidate.name === capability);
      if (!tool) throw agentError("NOT_FOUND", CODES.CAPABILITY_NOT_FOUND);
      // The workspace comes from the approving user, never from the arguments.
      const { user, host } = agentSession;
      if (!isAllowedEmail(user.email) || (host?.userId && host.userId !== user.id)) {
        throw agentError("FORBIDDEN", CODES.UNAUTHORIZED);
      }
      try {
        const workspaceId = await ensureWorkspaceForUser(user.id, user.email);
        return await tool.run(args ?? {}, { workspaceId, userId: user.id, scopes: [tool.requiredScope] });
      } catch (error) {
        // Same rule as MCP: the message may reach a third party, so keep it generic.
        console.error("[agent-auth] tool failed", {
          tool: tool.name,
          error: error instanceof Error ? error.name : "unknown",
        });
        throw agentError("INTERNAL_SERVER_ERROR", { code: "tool_failed", message: "The tool could not complete this request." });
      }
    },
  });

  const endpoints = Object.fromEntries(ENDPOINTS.map((name) => [name, plugin.endpoints[name]]));
  const init = plugin.init as (ctx: unknown) => void;

  return {
    ...plugin,
    endpoints,
    init(ctx: { adapter: unknown }) {
      init({ ...ctx, secondaryStorage: replayStorage(ctx.adapter as Adapter) });
    },
    hooks: { before: [guard, ...plugin.hooks.before] },
    schema: {
      ...plugin.schema,
      agentAuthReplay: { fields: { expiresAt: { type: "date", required: true, index: true } } },
    },
  } as unknown as BetterAuthPlugin;
}

/* -------------------------------------------------------------------------- */
/* Server-side helpers for the discovery route and the approval page          */
/* -------------------------------------------------------------------------- */

type Grant = { capability: string; status: string };

export type ConnectedAgent = {
  agent_id: string;
  name: string;
  status: string;
  host_name: string;
  agent_capability_grants: Grant[];
  last_used_at: Date | null;
};

/** The plugin is added conditionally, so `auth.api` cannot type these. */
export type AgentAuthApi = {
  getAgentConfiguration(input: { headers: Headers }): Promise<{ endpoints: Record<string, string> } & Row>;
  approveCapability(input: {
    headers: Headers;
    body: { agent_id: string; user_code: string; action: "approve" | "deny"; capabilities?: string[] };
  }): Promise<{ status?: string; error?: string }>;
  listAgents(input: { headers: Headers; query: Row }): Promise<{ agents: ConnectedAgent[] }>;
  revokeAgent(input: { headers: Headers; body: { agent_id: string } }): Promise<unknown>;
};

export const agentAuthApi = (auth: { api: unknown }) => auth.api as AgentAuthApi;

export type PendingApproval = {
  agentId: string;
  agentName: string;
  hostName: string;
  capabilities: string[];
};

/** What the approval page shows, found only by a live user code. */
export async function findPendingApproval(
  context: { adapter: unknown },
  input: { code: string; agentId?: string; userId: string },
): Promise<PendingApproval | null> {
  const adapter = context.adapter as Adapter;
  const rows = await adapter.findMany({
    model: "approvalRequest",
    where: [
      { field: "userCodeHash", value: await hashUserCode(input.code) },
      { field: "status", value: "pending" },
    ],
  });
  const request = rows.find((row) => unexpired(row) && (!input.agentId || row.agentId === input.agentId));
  if (!request) return null;
  const agent = await adapter.findOne({ model: "agent", where: [{ field: "id", value: request.agentId }] });
  if (!agent || (agent.status !== "pending" && agent.status !== "active")) return null;
  const host = await adapter.findOne({ model: "agentHost", where: [{ field: "id", value: agent.hostId }] });
  if ([agent.userId, host?.userId].some((owner) => owner && owner !== input.userId)) return null;
  const grants: Grant[] = await adapter.findMany({
    model: "agentCapabilityGrant",
    where: [{ field: "agentId", value: agent.id }],
  });
  const capabilities = [...new Set(grants.filter((g) => g.status === "pending").map((g) => g.capability))];
  if (capabilities.length === 0) return null;
  return {
    agentId: agent.id,
    agentName: agent.name,
    // The plugin does not sanitise or bound the host name in the token.
    hostName: String(host?.name || "Unnamed device").slice(0, 80),
    capabilities,
  };
}
