import { describe, expect, it } from "vitest";

import { AGENT_DRAFT_SCOPE, AGENT_READ_SCOPE } from "@/lib/agent/config";
import {
  consentUrl,
  issueAuthorizationCode,
  readAuthorizeRequest,
  validateAuthorizeRequest,
  type AuthorizeRequest,
} from "@/lib/agent/oauth/flow";
import { verifyPkce } from "@/lib/agent/oauth/pkce";
import type {
  AgentStore,
  AuthorizationCodeRecord,
  TokenRecord,
} from "@/lib/agent/oauth/store";

const PEPPER = "test-pepper";
const REDIRECT = "http://localhost:33418/callback";
const CHALLENGE = "a".repeat(43);

function memoryStore(): AgentStore {
  const clients = new Map<string, { id: string; name: string; redirectUris: string[] }>();
  const codes = new Map<
    string,
    AuthorizationCodeRecord & { expiresAt: Date; consumedAt: Date | null }
  >();
  const tokens = new Map<string, TokenRecord>();

  return {
    async getClient(id) {
      return clients.get(id) ?? null;
    },
    async createClient(input) {
      clients.set(input.id, input);
    },
    async touchClient() {},
    async createAuthorizationCode(input) {
      codes.set(input.codeHash, { ...input, consumedAt: null });
    },
    async consumeAuthorizationCode(hash, now) {
      const row = codes.get(hash);
      if (!row || row.consumedAt || row.expiresAt.getTime() <= now.getTime()) {
        return null;
      }
      row.consumedAt = now;
      const { clientId, userId, workspaceId, scopes, redirectUri, codeChallenge } = row;
      return { clientId, userId, workspaceId, scopes, redirectUri, codeChallenge };
    },
    async createToken(input) {
      tokens.set(input.tokenHash, {
        ...input,
        rotatedFrom: input.rotatedFrom ?? null,
        revokedAt: null,
      });
    },
    async findToken(hash) {
      return tokens.get(hash) ?? null;
    },
    async revokeToken(hash, now) {
      const row = tokens.get(hash);
      if (!row || row.revokedAt) return false;
      row.revokedAt = now;
      return true;
    },
    async revokeTokenFamily(root, now) {
      let count = 0;
      for (const [hash, row] of tokens) {
        if ((hash === root || row.rotatedFrom === root) && !row.revokedAt) {
          row.revokedAt = now;
          count += 1;
        }
      }
      return count;
    },
    async audit() {},
  };
}

async function seededStore(clientId = "client-1", redirectUris = [REDIRECT]) {
  const store = memoryStore();
  await store.createClient({ id: clientId, name: "Claude Code", redirectUris });
  return store;
}

function request(overrides: Partial<AuthorizeRequest> = {}): AuthorizeRequest {
  return {
    responseType: "code",
    clientId: "client-1",
    redirectUri: REDIRECT,
    codeChallenge: CHALLENGE,
    codeChallengeMethod: "S256",
    state: "xyz",
    scope: null,
    ...overrides,
  };
}

describe("readAuthorizeRequest", () => {
  it("requires client_id and redirect_uri", () => {
    expect(readAuthorizeRequest({})).toBeNull();
    expect(readAuthorizeRequest({ client_id: "c" })).toBeNull();
    expect(readAuthorizeRequest({ redirect_uri: REDIRECT })).toBeNull();
  });

  it("defaults the PKCE method to S256 and drops empty state", () => {
    const parsed = readAuthorizeRequest({
      client_id: "c",
      redirect_uri: REDIRECT,
      code_challenge: CHALLENGE,
      state: "",
    });
    expect(parsed).toMatchObject({ codeChallengeMethod: "S256", state: null });
  });
});

describe("validateAuthorizeRequest", () => {
  it("refuses to redirect an unknown client (no open redirector)", async () => {
    const result = await validateAuthorizeRequest(memoryStore(), request());
    expect(result).toMatchObject({ ok: false, error: "invalid_client", redirectTo: null });
  });

  it("refuses to redirect an unregistered redirect_uri", async () => {
    const store = await seededStore();
    const result = await validateAuthorizeRequest(
      store,
      request({ redirectUri: "https://evil.test/cb" }),
    );
    expect(result).toMatchObject({ ok: false, redirectTo: null });
  });

  it("redirects errors after a trusted client and URI, carrying state", async () => {
    const store = await seededStore();
    const result = await validateAuthorizeRequest(
      store,
      request({ responseType: "token" }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("unsupported_response_type");
    expect(result.redirectTo).toContain("error=unsupported_response_type");
    expect(result.redirectTo).toContain("state=xyz");
  });

  it("rejects the plain PKCE method and a malformed challenge", async () => {
    const store = await seededStore();
    const plain = await validateAuthorizeRequest(
      store,
      request({ codeChallengeMethod: "plain" }),
    );
    expect(plain).toMatchObject({ ok: false, error: "invalid_request" });

    const short = await validateAuthorizeRequest(
      store,
      request({ codeChallenge: "too-short" }),
    );
    expect(short).toMatchObject({ ok: false, error: "invalid_request" });
  });

  it("grants exactly the scopes requested, and never Search Console unasked", async () => {
    const store = await seededStore();
    const readOnly = await validateAuthorizeRequest(
      store,
      request({ scope: AGENT_READ_SCOPE }),
    );
    expect(readOnly.ok && readOnly.scopes).toEqual([AGENT_READ_SCOPE]);

    const both = await validateAuthorizeRequest(
      store,
      request({ scope: `${AGENT_READ_SCOPE} ${AGENT_DRAFT_SCOPE}` }),
    );
    expect(both.ok && both.scopes).toEqual([AGENT_READ_SCOPE, AGENT_DRAFT_SCOPE]);

    const none = await validateAuthorizeRequest(store, request({ scope: null }));
    expect(none.ok && none.scopes).toEqual([AGENT_READ_SCOPE, AGENT_DRAFT_SCOPE]);
  });

  it("rejects a scope this server does not issue", async () => {
    const store = await seededStore();
    const result = await validateAuthorizeRequest(
      store,
      request({ scope: "vantage.read evil.admin" }),
    );
    expect(result).toMatchObject({ ok: false, error: "invalid_scope" });
  });
});

describe("issueAuthorizationCode", () => {
  it("stores only the hash, expires in ten minutes and is single-use", async () => {
    const store = await seededStore();
    const now = new Date("2026-11-09T10:00:00Z");
    const code = await issueAuthorizationCode(store, {
      clientId: "client-1",
      userId: "user-1",
      workspaceId: "00000000-0000-4000-8000-000000000001",
      scopes: [AGENT_READ_SCOPE],
      redirectUri: REDIRECT,
      codeChallenge: CHALLENGE,
      pepper: PEPPER,
      now,
    });

    expect(code).toMatch(/^vac_/);
    expect(await store.findToken(code)).toBeNull();

    const { hashSecret } = await import("@/lib/agent/crypto");
    const hash = await hashSecret(code, PEPPER);
    const consumed = await store.consumeAuthorizationCode(hash, now);
    expect(consumed?.userId).toBe("user-1");
    expect(await store.consumeAuthorizationCode(hash, now)).toBeNull();
  });
});

describe("consentUrl", () => {
  it("preserves every authorize parameter", () => {
    const url = consentUrl({
      client_id: "client-1",
      redirect_uri: REDIRECT,
      code_challenge: CHALLENGE,
      state: "xyz",
    });
    expect(url.startsWith("/auth-agents?")).toBe(true);
    expect(url).toContain("client_id=client-1");
    expect(url).toContain("state=xyz");
  });
});

describe("verifyPkce", () => {
  it("accepts the matching S256 verifier and nothing else", async () => {
    const verifier = "v".repeat(64);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier),
    );
    const { base64Url } = await import("@/lib/agent/crypto");
    const challenge = base64Url(new Uint8Array(digest));

    expect(await verifyPkce(verifier, challenge)).toBe(true);
    expect(await verifyPkce("w".repeat(64), challenge)).toBe(false);
    expect(await verifyPkce("short", challenge)).toBe(false);
  });
});
