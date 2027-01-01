import { z } from "zod";

import { buildGscAuthorizationUrl } from "@/lib/integrations/google-search-console/api";
import {
  GSC_RETURN_PATHS,
  gscClientCredentials,
  gscRedirectUri,
  gscTokenEncryptionKey,
} from "@/lib/integrations/google-search-console/config";
import { GscConfigError } from "@/lib/integrations/google-search-console/errors";
import { gscRouteError } from "@/lib/integrations/google-search-console/http";
import {
  createGscOAuthState,
  GSC_RETURN_TARGETS,
  gscStateCookieHeader,
} from "@/lib/integrations/google-search-console/oauth-state";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

/**
 * Starts Google OAuth for Search Console. The state, PKCE verifier and user
 * binding live in an encrypted HttpOnly cookie, so the callback can verify the
 * flow without a server-side session store.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const rawWorkspace = url.searchParams.get("workspaceId");
  if (rawWorkspace !== null && !z.uuid().safeParse(rawWorkspace).success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }

  const returnTo = z.enum(GSC_RETURN_TARGETS).default("seo").safeParse(url.searchParams.get("returnTo") ?? undefined);
  if (!returnTo.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }

  const authorization = await authorizeWorkspace(
    rawWorkspace ?? undefined,
    req,
  );
  if (!authorization.ok) {
    return Response.json(
      { error: authorization.status === 401 ? "unauthorized" : "forbidden" },
      { status: authorization.status },
    );
  }

  try {
    const credentials = gscClientCredentials();
    const key = gscTokenEncryptionKey();
    const redirectUri = gscRedirectUri(req.url);
    const state = await createGscOAuthState({
      userId: authorization.userId,
      workspaceId: authorization.workspaceId,
      key,
      now: new Date(),
      returnTo: returnTo.data,
    });
    const location = buildGscAuthorizationUrl({
      clientId: credentials.clientId,
      redirectUri,
      state: state.state,
      codeChallenge: state.codeChallenge,
    });
    return new Response(null, {
      status: 302,
      headers: {
        location,
        "set-cookie": gscStateCookieHeader(state.cookieValue, {
          secure: url.protocol === "https:",
        }),
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    const mapped = gscRouteError(error);
    // Someone who clicked the link gets their page back, with the reason on it.
    if (req.headers.get("accept")?.includes("text/html")) {
      const query = new URLSearchParams({
        workspaceId: authorization.workspaceId,
        gsc_error: error instanceof GscConfigError ? "not_configured" : "connection_failed",
      });
      return new Response(null, {
        status: 302,
        headers: { location: `${GSC_RETURN_PATHS[returnTo.data]}?${query}`, "cache-control": "no-store" },
      });
    }
    return Response.json(mapped.body, {
      status: mapped.status,
      headers: { "cache-control": "no-store" },
    });
  }
}
