import {
  AGENT_AUTHORIZATION_CODE_TTL_SECONDS,
  AGENT_SCOPES,
  isAgentScope,
  parseScopes,
  type AgentScope,
} from "@/lib/agent/config";
import { hashSecret, randomToken } from "@/lib/agent/crypto";
import { isValidCodeChallenge } from "@/lib/agent/oauth/pkce";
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

  // Registration is advisory about scopes; the grant is what this server issues.
  const requested = request.scope ? parseScopes(request.scope) : [...AGENT_SCOPES];
  const unknown = request.scope
    ? request.scope.split(/\s+/).filter((scope) => scope && !isAgentScope(scope))
    : [];
  if (requested.length === 0 || unknown.length > 0) {
    return fail("invalid_scope", "A requested scope is not issued by this server.");
  }

  return { ok: true, client, scopes: requested, request };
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
