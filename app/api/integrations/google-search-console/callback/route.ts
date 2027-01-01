import { timingSafeEqual } from "@/lib/agent/crypto";
import {
  GSC_OAUTH_STATE_COOKIE,
  GSC_RETURN_PATHS,
  GSC_SCOPE,
  gscClientCredentials,
  gscRedirectUri,
  gscTokenEncryptionKey,
} from "@/lib/integrations/google-search-console/config";
import { exchangeGscCode, getGscService } from "@/lib/integrations/google-search-console/service";
import {
  GscApiError,
  GscConfigError,
} from "@/lib/integrations/google-search-console/errors";
import {
  gscStateCookieHeader,
  readCookie,
  readGscOAuthState,
  type GscReturnTo,
} from "@/lib/integrations/google-search-console/oauth-state";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

function pageRedirect(
  params: Record<string, string>,
  clearCookie: string | null,
  returnTo: GscReturnTo,
): Response {
  const query = new URLSearchParams(params).toString();
  const headers: Record<string, string> = {
    location: `${GSC_RETURN_PATHS[returnTo]}${query ? `?${query}` : ""}`,
    "cache-control": "no-store",
  };
  if (clearCookie) headers["set-cookie"] = clearCookie;
  return new Response(null, { status: 302, headers });
}

function errorCodeFor(error: unknown): string {
  if (error instanceof GscConfigError) return "not_configured";
  if (error instanceof GscApiError) {
    return error.code === "invalid_grant"
      ? "invalid_grant"
      : "token_exchange_failed";
  }
  return "connection_failed";
}

/**
 * Google OAuth callback. Verifies the encrypted state cookie against the query
 * state, re-checks the signed-in user and workspace, exchanges the code with
 * PKCE, encrypts the refresh token and stores the connection.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const secure = url.protocol === "https:";
  const clearCookie = gscStateCookieHeader("", { secure, maxAge: 0 });
  // Read the sealed state first, so every outcome goes back to where it started.
  const cookie = readCookie(
    req.headers.get("cookie"),
    GSC_OAUTH_STATE_COOKIE,
  );
  let sealed: Awaited<ReturnType<typeof readGscOAuthState>> = null;
  try {
    if (cookie) sealed = await readGscOAuthState(cookie, { key: gscTokenEncryptionKey(), now: new Date() });
  } catch {
    // Not configured: reported below.
  }
  const returnTo = sealed?.returnTo ?? "seo";
  const fail = (code: string, workspaceId?: string, clear: string | null = clearCookie) =>
    pageRedirect(
      {
        ...(workspaceId ? { workspaceId } : {}),
        gsc_error: code,
      },
      clear,
      returnTo,
    );

  if (!cookie) return fail("invalid_state");

  let clientId: string;
  let clientSecret: string;
  try {
    gscTokenEncryptionKey();
    const credentials = gscClientCredentials();
    clientId = credentials.clientId;
    clientSecret = credentials.clientSecret;
  } catch {
    return fail("not_configured");
  }

  const state = sealed;
  if (!state) return fail("invalid_state");

  const returnedState = url.searchParams.get("state") ?? "";
  if (!returnedState || !timingSafeEqual(returnedState, state.state)) {
    // Not the answer to this browser's request, so the real one can still finish.
    return fail("invalid_state", state.workspaceId, null);
  }

  const authorization = await authorizeWorkspace(state.workspaceId, req);
  if (
    !authorization.ok ||
    authorization.userId !== state.userId ||
    authorization.workspaceId !== state.workspaceId
  ) {
    return fail("forbidden");
  }

  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    return fail(oauthError === "access_denied" ? "access_denied" : "oauth_error", state.workspaceId);
  }

  const code = url.searchParams.get("code")?.trim();
  if (!code) return fail("missing_code", state.workspaceId);

  let tokens: Awaited<ReturnType<typeof exchangeGscCode>>;
  try {
    tokens = await exchangeGscCode({
      code,
      codeVerifier: state.codeVerifier,
      redirectUri: gscRedirectUri(req.url),
      clientId,
      clientSecret,
    });
  } catch (error) {
    return fail(errorCodeFor(error), state.workspaceId);
  }

  if (!tokens.refreshToken) {
    return fail("missing_refresh_token", state.workspaceId);
  }
  const scopes = tokens.scopes.length > 0 ? tokens.scopes : [GSC_SCOPE];
  if (!scopes.includes(GSC_SCOPE)) {
    return fail("scope_not_granted", state.workspaceId);
  }

  try {
    await getGscService().saveConnection({
      workspaceId: state.workspaceId,
      userId: state.userId,
      refreshToken: tokens.refreshToken,
      scopes,
    });
  } catch (error) {
    return fail(errorCodeFor(error), state.workspaceId);
  }

  return pageRedirect(
    { workspaceId: state.workspaceId, connected: "1" },
    clearCookie,
    returnTo,
  );
}
