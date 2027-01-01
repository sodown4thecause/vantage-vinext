import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { BASE, call, emptyDb, newAgentClient, newKey, ORIGIN, signIn, type Handler } from "./helpers/agent-auth";

const state = vi.hoisted(() => ({
  db: {} as Record<string, Array<Record<string, any>>>,
  queries: [] as Array<{ workspaceId: string; query: string }>,
  audit: [] as Array<Record<string, any>>,
  headers: new Headers(),
}));

vi.mock("@/lib/db/client", async () => {
  const schema = await vi.importActual<object>("@/lib/db/schema");
  return { hasDatabaseUrl: () => true, getDb: () => ({}), schema };
});
vi.mock("better-auth/adapters/drizzle", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return { drizzleAdapter: () => memoryAdapter(state.db) };
});
vi.mock("@/lib/auth/workspace", () => ({ ensureWorkspaceForUser: async (userId: string) => `ws-${userId}` }));
vi.mock("@/lib/rag/retrieve", () => ({
  retrieve: async (input: { workspaceId: string; query: string }) => {
    state.queries.push(input);
    if (input.query === "boom") throw new Error("secret connection string");
    return { passages: [], refused: true, reason: "nothing relevant" };
  },
}));
vi.mock("@/lib/agent/oauth/store", () => ({
  drizzleAgentStore: () => ({ audit: async (entry: Record<string, unknown>) => void state.audit.push(entry) }),
}));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));

let handler: Handler;
let otpSpy: ReturnType<typeof vi.spyOn>;

async function freshAuth(): Promise<Handler> {
  vi.resetModules();
  const { getAuth } = await import("@/lib/auth/server");
  return (req) => getAuth().handler(req);
}

beforeAll(async () => {
  vi.stubEnv("AGENT_AUTH_ENABLED", "on");
  vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  vi.stubEnv("INVITE_REQUIRED", "false");
  otpSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  Object.assign(state.db, emptyDb());
  handler = await freshAuth();
}, 60_000);
beforeEach(() => {
  state.queries.length = 0;
  vi.stubEnv("INVITE_REQUIRED", "false");
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type User = Awaited<ReturnType<typeof signIn>>;
type Client = Awaited<ReturnType<typeof newAgentClient>>;

const approve = (user: User, client: Client, code: string, extra: Record<string, unknown> = {}) =>
  call(handler, "POST", "/agent/approve-capability", {
    cookie: user.cookie,
    body: { agent_id: client.agentId, user_code: code, action: "approve", ...extra },
  });

/** Register, then approve as `user`. */
async function connect(user: User, capabilities = ["search_evidence"]) {
  const client = await newAgentClient(handler);
  const registered = await client.register(capabilities);
  const approved = await approve(user, client, registered.body.approval.user_code);
  expect(approved.status).toBe(200);
  return client;
}

describe("discovery and capabilities", () => {
  it("publishes delegated-only, device-code, Ed25519 discovery", async () => {
    const { GET } = await import("@/app/.well-known/agent-configuration/route");
    const config = (await (await GET()).json()) as any;
    expect(config.issuer).toBe(BASE);
    expect(config.modes).toEqual(["delegated"]);
    expect(config.approval_methods).toEqual(["device_authorization"]);
    expect(config.algorithms).toEqual(["Ed25519"]);
    expect(config.endpoints.register).toBe(`${BASE}/agent/register`);
    expect(config.endpoints).not.toHaveProperty("introspect");
    expect(config.endpoints).not.toHaveProperty("rotate_host_key");
  });

  it("lists exactly the read and draft tools", async () => {
    const { agentTools } = await import("@/lib/agent/mcp/tools");
    const listed = await call(handler, "GET", "/capability/list");
    expect(listed.body.capabilities.map((c: any) => c.name)).toEqual(agentTools().map((t) => t.name));
    const one = await call(handler, "GET", "/capability/describe?name=search_evidence");
    expect(one.body.input).toEqual(agentTools().find((t) => t.name === "search_evidence")!.inputSchema);
  });

  it("leaves tools outside the read and draft scopes out", async () => {
    const { capabilitiesFromTools } = await import("@/lib/auth/agent-auth");
    const tool = (name: string, requiredScope: string) => ({ name, description: name, inputSchema: {}, requiredScope }) as never;
    expect(capabilitiesFromTools([tool("a", "vantage.read"), tool("post_reply", "vantage.write")]).map((c) => c.name)).toEqual(["a"]);
  });

  it("refuses an unknown capability with the plugin's APIError through auth.handler", async () => {
    const result = await (await newAgentClient(handler)).register(["post_reply"]);
    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ error:"invalid_capabilities", invalid_capabilities: ["post_reply"] });
  });

  it("does not expose endpoints that skip approval or add surface", async () => {
    const user = await signIn(handler, otpSpy);
    for (const path of ["/agent/grant-capability", "/host/create", "/host/update", "/host/switch-account", "/host/enroll", "/host/rotate-key", "/agent/claim", "/agent/introspect", "/capability/batch-execute", "/agent/ciba/authorize"]) {
      expect((await call(handler, "POST", path, { cookie: user.cookie, body: {} })).status, path).toBe(404);
    }
    expect((await call(handler, "GET", "/agent/session")).status).toBe(404);
  });
});

describe("register, approve, execute, revoke", () => {
  it("runs end to end with a real Ed25519 key, scoped to the approving user's workspace", async () => {
    const user = await signIn(handler, otpSpy);
    const other = await signIn(handler, otpSpy);
    const client = await newAgentClient(handler);

    const registered = await client.register(["search_evidence", "get_workspace_context"]);
    expect(registered.body.status).toBe("pending");
    expect(registered.body.approval.method).toBe("device_authorization");
    expect(registered.body.approval.verification_uri).toBe(`${ORIGIN}/device/capabilities`);
    expect(registered.body.agent_capability_grants.map((g: any) => g.status)).toEqual(["pending", "pending"]);

    const early = await client.execute("search_evidence", { query: "pricing" });
    expect(early.status).toBe(403);
    expect(early.body.error).toBe("agent_pending");

    expect((await approve(user, client, registered.body.approval.user_code, { capabilities: ["search_evidence"] })).status).toBe(200);

    const done = await client.execute("search_evidence", { query: "pricing", workspaceId: `ws-${other.userId}` });
    expect(done.status).toBe(200);
    expect(done.body.data).toEqual({ passages: [], refused: true, reason: "nothing relevant" });
    expect(state.queries).toEqual([{ workspaceId: `ws-${user.userId}`, query: "pricing", limit: undefined }]);

    const unapproved = await client.execute("get_workspace_context");
    expect(unapproved.status).toBe(403);
    expect(unapproved.body.error).toBe("capability_not_granted");

    const revoked = await call(handler, "POST", "/agent/revoke", { cookie: user.cookie, body: { agent_id: client.agentId } });
    expect(revoked.status).toBe(200);
    const after = await client.execute("search_evidence", { query: "pricing" });
    expect(after.status).toBe(403);
    expect(after.body.error).toBe("agent_revoked");
    expect(state.queries).toHaveLength(1);
    expect(state.audit.map((a) => a.event)).toEqual(expect.arrayContaining(["agent_auth.capability.approved", "agent_auth.agent.revoked"]));
  });

  it("hides tool failure details", async () => {
    const client = await connect(await signIn(handler, otpSpy));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await client.execute("search_evidence", { query: "boom" });
    errorSpy.mockRestore();
    expect(failed.status).toBe(500);
    expect(failed.body.error).toBe("tool_failed");
    expect(JSON.stringify(failed.body)).not.toContain("secret");
  });

  it("refuses expired, replayed and wrong-audience tokens, on every instance", async () => {
    const client = await connect(await signIn(handler, otpSpy));

    const stale = await client.execute("search_evidence", { query: "a" }, await client.agentToken({}, -120));
    expect(stale.status).toBe(401);
    expect(stale.body.error).toBe("invalid_jwt");
    expect(stale.headers.get("www-authenticate")).toContain("/.well-known/agent-configuration");

    const token = await client.agentToken();
    expect((await client.execute("search_evidence", { query: "a" }, token)).status).toBe(200);
    const again = await client.execute("search_evidence", { query: "a" }, token);
    expect(again.body.error).toBe("jti_replay");

    // A second Worker instance has its own memory but the same database.
    const elsewhere = await freshAuth();
    const replayed = await call(elsewhere, "POST", "/capability/execute", { token, body: { capability: "search_evidence", arguments: { query: "a" } } });
    expect(replayed.status).toBe(401);
    expect(replayed.body.error).toBe("jti_replay");
    expect(state.db.agentAuthReplay!.length).toBeGreaterThan(0);

    const foreign = await client.execute("search_evidence", { query: "a" }, await client.agentToken({ aud: "https://evil.example" }));
    expect(foreign.status).toBe(401);
  });

  it("drops grants once the agent session expires", async () => {
    const client = await connect(await signIn(handler, otpSpy));
    const row = state.db.agent!.find((a) => a.id === client.agentId)!;
    const ttl = row.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30 * 60_000);
    row.expiresAt = new Date(Date.now() - 1000);
    const result = await client.execute("search_evidence", { query: "a" });
    expect(result.status).toBe(403);
    expect(result.body.error).toBe("capability_not_granted");
  });

  it("needs a fresh approval for capabilities asked for later", async () => {
    const user = await signIn(handler, otpSpy);
    const client = await connect(user);
    const asked = await call(handler, "POST", "/agent/request-capability", {
      token: await client.agentToken(),
      body: { capabilities: ["get_workspace_context"] },
    });
    expect(asked.body.status).toBe("pending");
    expect((await client.execute("get_workspace_context")).status).toBe(403);
  });
});

describe("approval rules", () => {
  it("needs the code, for approve and for deny", async () => {
    const user = await signIn(handler, otpSpy);
    const client = await newAgentClient(handler);
    const registered = await client.register(["search_evidence"]);
    for (const action of ["approve", "deny"]) {
      const missing = await call(handler, "POST", "/agent/approve-capability", { cookie: user.cookie, body: { agent_id: client.agentId, action } });
      expect(missing.body.error).toBe("invalid_user_code");
      expect((await approve(user, client, "AAAA-AAAA", { action })).body.error).toBe("invalid_user_code");
    }
    const code: string = registered.body.approval.user_code;
    expect((await approve(user, client, code.replace("-", "").toLowerCase())).status).toBe(200);
  });

  it("refuses a code once it has expired", async () => {
    const user = await signIn(handler, otpSpy);
    const client = await newAgentClient(handler);
    const registered = await client.register(["search_evidence"]);
    for (const row of state.db.approvalRequest!.filter((r) => r.agentId === client.agentId)) row.expiresAt = new Date(Date.now() - 1000);
    expect((await approve(user, client, registered.body.approval.user_code)).status).toBe(403);
  });

  it("accepts a new code after an earlier one ran out", async () => {
    const user = await signIn(handler, otpSpy);
    const client = await connect(user);
    const ask = async (name: string) => (await call(handler, "POST", "/agent/request-capability", {
      token: await client.agentToken(), body: { capabilities: [name] },
    })).body.approval.user_code as string;
    await ask("get_workspace_context");
    for (const row of state.db.approvalRequest!.filter((r) => r.agentId === client.agentId && r.status === "pending")) row.expiresAt = new Date(Date.now() - 1000);
    expect((await approve(user, client, await ask("list_saved_artifacts"))).status).toBe(200);
  });

  it("needs a session, a same-origin request and a recent sign-in", async () => {
    const user = await signIn(handler, otpSpy);
    const client = await newAgentClient(handler);
    const code = (await client.register(["search_evidence"])).body.approval.user_code;

    const anonymous = await call(handler, "POST", "/agent/approve-capability", { body: { agent_id: client.agentId, user_code: code, action: "approve" } });
    expect(anonymous.status).toBe(401);

    // Better Auth skips origin checks under test, so turn them on to prove the endpoint gets them.
    const { getAuth } = await import("@/lib/auth/server");
    const context = await getAuth().$context;
    const skip = context.skipOriginCheck;
    context.skipOriginCheck = false;
    const crossSite = await call((req) => getAuth().handler(req), "POST", "/agent/approve-capability", {
      cookie: user.cookie,
      origin: "https://evil.example",
      body: { agent_id: client.agentId, user_code: code, action: "approve" },
    });
    context.skipOriginCheck = skip;
    expect(crossSite.status).toBe(403);

    for (const row of state.db.session!.filter((s) => s.userId === user.userId)) row.createdAt = new Date(Date.now() - 3_600_000);
    // The plugin drops its own 403 here (ctx.json status), so check that nothing was approved.
    expect((await approve(user, client, code)).body.error).toBe("fresh_session_required");
    expect(state.db.agent!.find((a) => a.id === client.agentId)!.status).toBe("pending");
  });

  it("respects the invite gate", async () => {
    const user = await signIn(handler, otpSpy);
    const connected = await connect(user);
    const client = await newAgentClient(handler);
    const code = (await client.register(["search_evidence"])).body.approval.user_code;
    vi.stubEnv("INVITE_REQUIRED", "true");
    vi.stubEnv("SIGNUP_ALLOWLIST", "someone-else@example.com");
    expect((await approve(user, client, code)).status).toBe(403);
    expect((await connected.execute("search_evidence", { query: "a" })).status).toBe(403);
    expect(state.queries).toHaveLength(0);
  });

  it("keeps a device with its first owner", async () => {
    const owner = await signIn(handler, otpSpy);
    const intruder = await signIn(handler, otpSpy);
    const first = await connect(owner);

    const second = await newAgentClient(handler);
    second.hostKey.jwk = first.hostKey.jwk;
    second.hostKey.sign = first.hostKey.sign;
    const registered = await second.register(["search_evidence"], {}, { force_approval: true });
    expect(registered.body.host_id).toBe(first.hostId);
    expect((await approve(intruder, second, registered.body.approval.user_code)).status).toBe(403);
    expect((await first.execute("search_evidence", { query: "a" })).status).toBe(200);
  });

  it("caps active agents per user", async () => {
    const user = await signIn(handler, otpSpy);
    const { AGENT_AUTH_LIMITS } = await import("@/lib/auth/agent-auth");
    for (let i = 0; i < AGENT_AUTH_LIMITS.maxAgentsPerUser; i += 1) {
      state.db.agent!.push({ id: `seed-${user.userId}-${i}`, userId: user.userId, status: "active", expiresAt: new Date(Date.now() + 60_000) });
    }
    const client = await newAgentClient(handler);
    const code = (await client.register(["search_evidence"])).body.approval.user_code;
    expect((await approve(user, client, code)).body.error).toBe("agent_limit_reached");
  });
});

describe("registration rules", () => {
  it("needs at least one capability, so no agent is active without approval", async () => {
    const result = await (await newAgentClient(handler)).register([]);
    expect(result.status).toBe(400);
  });

  it("refuses remote key URLs, which would make the server fetch them", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    for (const claim of ["host_jwks_url", "agent_jwks_url"]) {
      const result = await (await newAgentClient(handler)).register(["search_evidence"], { [claim]: "https://evil.example/keys" });
      expect(result.status, claim).toBe(400);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it.each([
    ["a byte-order mark", (part: string) => Buffer.from(`\uFEFF${Buffer.from(part, "base64url").toString()}`).toString("base64url")],
    ["a space", (part: string) => `${part.slice(0, 8)} ${part.slice(8)}`],
  ])("applies its checks to a token the plugin can read despite %s", async (_name, mangle) => {
    const client = await newAgentClient(handler);
    const [header, payload] = (await client.hostToken({ host_jwks_url: "https://evil.example/keys" })).split(".");
    const signed = `${header}.${mangle(payload!)}`;
    const result = await call(handler, "POST", "/agent/register", {
      token: `${signed}.${await client.hostKey.sign(signed)}`,
      body: { name: "x", capabilities: ["search_evidence"] },
    });
    expect([400, 401]).toContain(result.status);
  });

  it("does not let a copied key id join someone else's device", async () => {
    const owner = await signIn(handler, otpSpy);
    const victim = await newAgentClient(handler);
    victim.hostKey.jwk = { ...victim.hostKey.jwk, kid: "laptop" };
    const registered = await victim.register(["search_evidence"]);
    await approve(owner, victim, registered.body.approval.user_code);

    const attacker = await newAgentClient(handler);
    attacker.hostKey.jwk = { ...attacker.hostKey.jwk, kid: "laptop" };
    const result = await attacker.register(["search_evidence"]);
    expect(result.status).toBe(400);
    expect(result.body.error).toBe("invalid_public_key");
    expect(state.db.agent!.filter((a) => a.hostId === victim.hostId)).toHaveLength(1);
  });

  it("refuses non-Ed25519 host keys and autonomous mode", async () => {
    const rsaHost = await (await newAgentClient(handler)).register(["search_evidence"], { host_public_key: { kty: "RSA", n: "x", e: "AQAB" } });
    expect(rsaHost.status).toBe(400);
    expect(rsaHost.body.error).toBe("unsupported_algorithm");
    const autonomous = await (await newAgentClient(handler)).register(["search_evidence"], {}, { mode: "autonomous" });
    expect(autonomous.status).toBe(400);
    expect(autonomous.body.error).toBe("unsupported_mode");
    expect((await newKey()).jwk.crv).toBe("Ed25519");
  });
});

describe("replay store", () => {
  it("refuses the second of two concurrent uses of a token id through the primary key", async () => {
    const { replayStorage } = await import("@/lib/auth/agent-auth");
    const rows = new Map<string, any>();
    const storage = replayStorage({
      findOne: async ({ where }) => rows.get(where[0]!.value) ?? null,
      findMany: async () => [],
      create: async ({ data }) => {
        if (rows.has(data.id)) throw new Error("duplicate key value violates unique constraint");
        rows.set(data.id, data);
      },
      update: async () => {},
      deleteMany: async () => {},
    });
    const results = await Promise.allSettled([storage.set("jti", "1", 90), storage.set("jti", "1", 90)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.body.error).toBe("jti_replay");
  });
});

describe("better-call copies", () => {
  it("runs the plugin on better-auth's better-call: the 1.3.2 copy is only named in types", () => {
    const root = realpathSync("node_modules/@better-auth/agent-auth");
    expect(existsSync(join(dirname(root), "../better-call/package.json"))).toBe(true);
    for (const file of ["index.js", "chunk-E6WKTJNE.js", "chunk-FHNDAZ4X.js"]) {
      expect(readFileSync(join(root, "dist", file), "utf8")).not.toMatch(/from ["']better-call/);
    }
  });
});
