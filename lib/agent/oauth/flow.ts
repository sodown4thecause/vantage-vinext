import {
  AGENT_ACCESS_TOKEN_TTL_SECONDS,
  AGENT_AUTHORIZATION_CODE_TTL_SECONDS,
  AGENT_REFRESH_TOKEN_TTL_SECONDS,
  DEFAULT_AGENT_SCOPES,
  parseScopes,
  type AgentScope,
} from "@/lib/agent/config";
import { hashSecret, randomToken } from "@/lib/agent/crypto";
import { isValidCodeChallenge, verifyPkce } from "@/lib/agent/oauth/pkce";
import type { AgentStore, OAuthClientRecord } from "@/lib/agent/oauth/store";

export type AuthorizeRequest = {
  responseType: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state: string | null;
  scope: string | null;
};

export type AuthorizeValidation =
  | {
      ok: true;
      client: OAuthClientRecord;
      scopes: AgentScope[];
      request: AuthorizeRequest;
    }
  | { ok: false; error: string; description: string; redirectTo: string | null };

export type OAuthErrorBody = { error: string; error_description: string };

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};

export type TokenResult =
  | { ok: true; body: TokenResponse }
  | { ok: false; status: number; body: OAuthErrorBody };

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0]?.trim() ?? "";
  return value?.trim() ?? "";
}

/** Reads the authorize query. Null when a required parameter is missing. */
export function readAuthorizeRequest(
  input: Record<string, string | string[] | undefined>,
): AuthorizeRequest | null {
  const clientId = first(input.client_id);
  const redirectUri = first(input.redirect_uri);
  if (!clientId || !redirectUri) return null;
  return {
    responseType: first(input.response_type),
    clientId,
    redirectUri,
    codeChallenge: first(input.code_challenge),
    codeChallengeMethod: first(input.code_challenge_method) || "S256",
    state: first(input.state) || null,
    scope: first(input.scope) || null,
  };
}

export function buildErrorRedirect(
  redirectUri: string,
  error: string,
  description: string,
  state: string | null,
): string {
  const url = new URL(redirectUri);
  url.searchParams.set("error", error);
  url.searchParams.set("error_description", description);
  if (state) url.searchParams.set("state", state);
  return url.toString();
}

/** The consent URL, so a sign-in can return to the same authorization request. */
export function consentUrl(
  params: Record<string, string | string[] | undefined>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const single = Array.isArray(value) ? value[0] : value;
    if (typeof single === "string") query.set(key, single);
  }
  return `/auth-agents?${query.toString()}`;
}

/**
 * Validates an authorize request. A bad client or redirect URI must not
 * redirect (RFC 6749 §4.1.2.1): redirecting would turn this endpoint into an
 * open redirector. Everything after that point redirects with an error code.
 */
export async function validateAuthorizeRequest(
  store: AgentStore,
  request: AuthorizeRequest,
): Promise<AuthorizeValidation> {
  const client = await store.getClient(request.clientId);
  if (!client) {
    return { ok: false, error: "invalid_client", description: "Unknown client.", redirectTo: null };
  }
  if (!client.redirectUris.includes(request.redirectUri)) {
    return {
      ok: false,
      error: "invalid_request",
      description: "redirect_uri is not registered for this client.",
      redirectTo: null,
    };
  }

  const fail = (error: string, description: string): AuthorizeValidation => ({
    ok: false,
    error,
    description,
    redirectTo: buildErrorRedirect(request.redirectUri, error, description, request.state),
  });

  if (request.responseType !== "code") {
    return fail("unsupported_response_type", "Only response_type=code is supported.");
  }
  if (request.codeChallengeMethod !== "S256") {
    return fail("invalid_request", "code_challenge_method must be S256.");
  }
  if (!isValidCodeChallenge(request.codeChallenge)) {
    return fail("invalid_request", "code_challenge is missing or malformed.");
  }

  // Strict here, unlike registration: an agent that asks for a scope we do not
  // have should learn that now, not silently receive less than it requested.
  let scopes: AgentScope[] = [...DEFAULT_AGENT_SCOPES];
  if (request.scope) {
    const asked = new Set(request.scope.split(/\s+/).filter(Boolean));
    const granted = parseScopes(request.scope);
    if (granted.length === 0 || granted.length !== asked.size) {
      return fail("invalid_scope", "A requested scope is not issued by this server.");
    }
    scopes = granted;
  }

  return { ok: true, client, scopes, request };
}

/** Issues a single-use code. The raw value is returned once; only its hash is stored. */
export async function issueAuthorizationCode(
  store: AgentStore,
  input: {
    clientId: string;
    userId: string;
    workspaceId: string;
    scopes: AgentScope[];
    redirectUri: string;
    codeChallenge: string;
    pepper: string;
    now: Date;
  },
): Promise<string> {
  const code = randomToken("vac");
  await store.createAuthorizationCode({
    codeHash: await hashSecret(code, input.pepper),
    clientId: input.clientId,
    userId: input.userId,
    workspaceId: input.workspaceId,
    scopes: input.scopes,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    expiresAt: new Date(
      input.now.getTime() + AGENT_AUTHORIZATION_CODE_TTL_SECONDS * 1_000,
    ),
  });
  return code;
}

/**
 * Access and refresh pair. `rotatedFrom` is the refresh *root* of the chain, not
 * the immediate predecessor, so `revokeTokenFamily(root)` kills every
 * descendant in one statement.
 */
async function issueTokens(
  store: AgentStore,
  input: {
    clientId: string;
    userId: string;
    workspaceId: string;
    scopes: readonly AgentScope[];
    audience: string;
    pepper: string;
    now: Date;
    rotatedFrom?: string | null;
  },
): Promise<TokenResponse> {
  const accessToken = randomToken("vat");
  const refreshToken = randomToken("vrt");
  const scopes = [...input.scopes];

  await store.createToken({
    tokenHash: await hashSecret(accessToken, input.pepper),
    kind: "access",
    clientId: input.clientId,
    userId: input.userId,
    workspaceId: input.workspaceId,
    scopes,
    audience: input.audience,
    expiresAt: new Date(input.now.getTime() + AGENT_ACCESS_TOKEN_TTL_SECONDS * 1_000),
  });
  await store.createToken({
    tokenHash: await hashSecret(refreshToken, input.pepper),
    kind: "refresh",
    clientId: input.clientId,
    userId: input.userId,
    workspaceId: input.workspaceId,
    scopes,
    audience: input.audience,
    expiresAt: new Date(input.now.getTime() + AGENT_REFRESH_TOKEN_TTL_SECONDS * 1_000),
    rotatedFrom: input.rotatedFrom ?? null,
  });

  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: AGENT_ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    scope: scopes.join(" "),
  };
}

const invalidGrant = (description: string): TokenResult => ({
  ok: false,
  status: 400,
  body: { error: "invalid_grant", error_description: description },
});

export async function exchangeAuthorizationCode(
  store: AgentStore,
  input: {
    clientId: string;
    code: string;
    redirectUri: string;
    codeVerifier: string;
    audience: string;
    pepper: string;
    now: Date;
  },
): Promise<TokenResult> {
  // Consumption is atomic, so a replayed code fails even under a race.
  const record = await store.consumeAuthorizationCode(
    await hashSecret(input.code, input.pepper),
    input.now,
  );
  if (!record) return invalidGrant("The authorization code is invalid, used or expired.");
  if (record.clientId !== input.clientId) {
    return invalidGrant("The code was issued to another client.");
  }
  if (record.redirectUri !== input.redirectUri) {
    return invalidGrant("redirect_uri does not match the authorization request.");
  }
  if (!(await verifyPkce(input.codeVerifier, record.codeChallenge))) {
    return invalidGrant("code_verifier does not match the code challenge.");
  }

  return {
    ok: true,
    body: await issueTokens(store, {
      clientId: record.clientId,
      userId: record.userId,
      workspaceId: record.workspaceId,
      scopes: record.scopes,
      audience: input.audience,
      pepper: input.pepper,
      now: input.now,
    }),
  };
}

export async function refreshAccessToken(
  store: AgentStore,
  input: {
    clientId: string;
    refreshToken: string;
    audience: string;
    pepper: string;
    now: Date;
  },
): Promise<TokenResult> {
  const tokenHash = await hashSecret(input.refreshToken, input.pepper);
  const record = await store.findToken(tokenHash);
  if (!record || record.kind !== "refresh") {
    return invalidGrant("The refresh token is invalid.");
  }
  if (record.clientId !== input.clientId) {
    return invalidGrant("The refresh token was issued to another client.");
  }
  if (record.expiresAt.getTime() <= input.now.getTime()) {
    return invalidGrant("The refresh token has expired; authorize again.");
  }

  const root = record.rotatedFrom ?? tokenHash;
  // A revoked refresh token being presented again means either a replay of a
  // rotated-away token or a stolen copy. Both are treated as compromise: the
  // whole family dies and the user re-authorizes.
  if (record.revokedAt) {
    await store.revokeTokenFamily(root, input.now);
    return invalidGrant("The refresh token was already used; this grant is revoked.");
  }
  if (!(await store.revokeToken(tokenHash, input.now))) {
    await store.revokeTokenFamily(root, input.now);
    return invalidGrant("The refresh token was already used; this grant is revoked.");
  }

  return {
    ok: true,
    body: await issueTokens(store, {
      clientId: record.clientId,
      userId: record.userId,
      workspaceId: record.workspaceId,
      scopes: record.scopes,
      // Keep the audience the grant was issued for, not whatever the request says.
      audience: record.audience,
      pepper: input.pepper,
      now: input.now,
      rotatedFrom: root,
    }),
  };
}

/** RFC 7009 revocation. False means the token was unknown or already revoked. */
export async function revokeToken(
  store: AgentStore,
  input: { token: string; pepper: string; now: Date },
): Promise<boolean> {
  const tokenHash = await hashSecret(input.token, input.pepper);
  const record = await store.findToken(tokenHash);
  if (!record) return false;

  if (record.kind === "refresh") {
    const root = record.rotatedFrom ?? tokenHash;
    const family = await store.revokeTokenFamily(root, input.now);
    const self = await store.revokeToken(tokenHash, input.now);
    return family > 0 || self;
  }
  return store.revokeToken(tokenHash, input.now);
}
