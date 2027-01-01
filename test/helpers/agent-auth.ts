/**
 * Shared harness for the Agent Auth tests. The real lib/auth/server.ts runs; only
 * the database underneath is swapped for Better Auth's in-memory adapter.
 */
export type MemoryDb = Record<string, Array<Record<string, any>>>;

export const emptyDb = (): MemoryDb => ({
  user: [],
  session: [],
  account: [],
  verification: [],
  rateLimit: [],
  agentHost: [],
  agent: [],
  agentCapabilityGrant: [],
  approvalRequest: [],
  agentAuthReplay: [],
});

export const ORIGIN = "http://localhost:3000";
export const BASE = `${ORIGIN}/api/auth`;

const b64 = (value: Uint8Array | string) => Buffer.from(value as Uint8Array).toString("base64url");

export type Key = { jwk: Record<string, string>; sign(data: string): Promise<string> };

export async function newKey(): Promise<Key> {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const { kty, crv, x } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    jwk: { kty: kty!, crv: crv!, x: x! },
    async sign(data) {
      return b64(new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(data))));
    },
  };
}

export async function signJwt(key: Key, typ: string, claims: Record<string, unknown>, iatOffset = 0) {
  const iat = Math.floor(Date.now() / 1000) + iatOffset;
  const header = b64(JSON.stringify({ alg: "EdDSA", typ }));
  const payload = b64(JSON.stringify({ iat, exp: iat + 60, jti: crypto.randomUUID(), aud: BASE, ...claims }));
  return `${header}.${payload}.${await key.sign(`${header}.${payload}`)}`;
}

export type Handler = (req: Request) => Promise<Response>;

export async function call(
  handler: Handler,
  method: "GET" | "POST",
  path: string,
  options: { token?: string; cookie?: string; body?: unknown; origin?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.cookie) {
    headers.cookie = options.cookie;
    headers.origin = options.origin ?? ORIGIN;
  }
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await handler(
    new Request(`${BASE}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
  );
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: (text ? JSON.parse(text) : null) as any };
}

/** An agent client: one host key, one agent key. */
export async function newAgentClient(handler: Handler) {
  const hostKey = await newKey();
  const agentKey = await newKey();
  const client = {
    hostKey,
    agentKey,
    agentId: "",
    hostId: "",
    hostToken: (claims: Record<string, unknown> = {}, iatOffset = 0) =>
      signJwt(
        hostKey,
        "host+jwt",
        { iss: client.hostId || "thumbprint", host_public_key: hostKey.jwk, agent_public_key: agentKey.jwk, host_name: "Test laptop", ...claims },
        iatOffset,
      ),
    agentToken: (claims: Record<string, unknown> = {}, iatOffset = 0) =>
      signJwt(agentKey, "agent+jwt", { sub: client.agentId, iss: client.hostId, ...claims }, iatOffset),
    async register(capabilities: string[], claims: Record<string, unknown> = {}, body: Record<string, unknown> = {}) {
      const result = await call(handler, "POST", "/agent/register", {
        token: await client.hostToken(claims),
        body: { name: "Research agent", capabilities, ...body },
      });
      if (result.status === 200) {
        client.agentId = result.body.agent_id;
        client.hostId = result.body.host_id;
      }
      return result;
    },
    async execute(capability: string, args: Record<string, unknown> = {}, token?: string) {
      return call(handler, "POST", "/capability/execute", {
        token: token ?? (await client.agentToken()),
        body: { capability, arguments: args },
      });
    },
  };
  return client;
}

/** Signs in through the real email-code endpoints. Codes go to console.info in tests. */
export async function signIn(handler: Handler, spy: { mock: { calls: unknown[][] } }, email = `u-${crypto.randomUUID()}@example.com`) {
  await call(handler, "POST", "/email-otp/send-verification-otp", { body: { email, type: "sign-in" } });
  const line = spy.mock.calls.map((c) => String(c[0])).reverse().find((t) => t.includes(email));
  const otp = /(\d{6})\s*$/.exec(line ?? "")?.[1];
  const response = await handler(
    new Request(`${BASE}/sign-in/email-otp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, otp }),
    }),
  );
  if (response.status !== 200) throw new Error(`sign-in failed: ${response.status}`);
  const cookie = response.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");
  const { user } = (await response.json()) as { user: { id: string } };
  return { email, cookie, userId: user.id };
}
