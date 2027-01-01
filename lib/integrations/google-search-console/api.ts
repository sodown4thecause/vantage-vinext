import {
  GSC_API_BASE,
  GSC_AUTH_ENDPOINT,
  GSC_SCOPE,
  GSC_TOKEN_ENDPOINT,
} from "./config";
import { GscApiError, GscReauthRequiredError } from "./errors";

export type GoogleFetch = typeof fetch;

export type GscSite = {
  siteUrl: string;
  permissionLevel: string;
};

export type GscPerformanceRow = {
  keys: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

export const GSC_PERFORMANCE_DIMENSIONS = [
  "query",
  "page",
  "country",
  "device",
  "date",
  "searchAppearance",
] as const;

export type GscPerformanceDimension =
  (typeof GSC_PERFORMANCE_DIMENSIONS)[number];

export function buildGscAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(GSC_AUTH_ENDPOINT);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GSC_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

type TokenPayload = {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  scope?: unknown;
  error?: unknown;
  error_description?: unknown;
};

async function postToken(
  params: Record<string, string>,
  fetchImpl: GoogleFetch,
): Promise<{ status: number; ok: boolean; body: TokenPayload | null }> {
  const response = await fetchImpl(GSC_TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(params).toString(),
  });
  const body = (await response.json().catch(() => null)) as TokenPayload | null;
  return { status: response.status, ok: response.ok, body };
}

function splitScopes(value: unknown): string[] {
  return typeof value === "string" ? value.split(/\s+/).filter(Boolean) : [];
}

export async function exchangeGscAuthorizationCode(input: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: GoogleFetch;
}): Promise<{
  accessToken: string;
  refreshToken: string | null;
  scopes: string[];
  expiresIn: number;
}> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const result = await postToken(
    {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: input.redirectUri,
      client_id: input.clientId,
      client_secret: input.clientSecret,
    },
    fetchImpl,
  );
  const accessToken = result.body?.access_token;
  if (!result.ok || typeof accessToken !== "string" || !accessToken) {
    const code =
      typeof result.body?.error === "string"
        ? result.body.error
        : "token_exchange_failed";
    throw new GscApiError("Google token exchange failed.", result.status, code);
  }
  const refreshToken =
    typeof result.body?.refresh_token === "string" &&
    result.body.refresh_token
      ? result.body.refresh_token
      : null;
  const expiresIn =
    typeof result.body?.expires_in === "number" ? result.body.expires_in : 0;
  return {
    accessToken,
    refreshToken,
    scopes: splitScopes(result.body?.scope),
    expiresIn,
  };
}

export async function refreshGscAccessToken(input: {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: GoogleFetch;
}): Promise<{
  accessToken: string;
  refreshToken: string | null;
  scopes: string[];
  expiresIn: number;
}> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const result = await postToken(
    {
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
      client_id: input.clientId,
      client_secret: input.clientSecret,
    },
    fetchImpl,
  );
  const errorCode =
    typeof result.body?.error === "string" ? result.body.error : "";
  if (errorCode === "invalid_grant") {
    throw new GscReauthRequiredError();
  }
  const accessToken = result.body?.access_token;
  if (!result.ok || typeof accessToken !== "string" || !accessToken) {
    throw new GscApiError(
      "Google token refresh failed.",
      result.status,
      errorCode || "token_refresh_failed",
    );
  }
  return {
    accessToken,
    refreshToken:
      typeof result.body?.refresh_token === "string" &&
      result.body.refresh_token
        ? result.body.refresh_token
        : null,
    scopes: splitScopes(result.body?.scope),
    expiresIn:
      typeof result.body?.expires_in === "number" ? result.body.expires_in : 0,
  };
}

async function googleApiError(
  response: Response,
  fallbackCode: string,
): Promise<GscApiError> {
  let code = fallbackCode;
  let message = "Google Search Console request failed.";
  try {
    const body = (await response.json()) as {
      error?: { code?: number; message?: string; status?: string };
    };
    if (typeof body.error?.status === "string") code = body.error.status;
    if (typeof body.error?.message === "string") message = body.error.message;
  } catch {
    // Ignore malformed error bodies; the status is still actionable.
  }
  return new GscApiError(message, response.status, code);
}

const isObject = <T,>(body: T | null): body is T => body !== null && typeof body === "object" && !Array.isArray(body);

/** GET https://www.googleapis.com/webmasters/v3/sites */
export async function listGscSites(
  accessToken: string,
  fetchImpl: GoogleFetch = fetch,
): Promise<GscSite[]> {
  const response = await fetchImpl(`${GSC_API_BASE}/sites`, {
    method: "GET",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
    },
  });
  if (!response.ok) {
    throw await googleApiError(response, "sites_list_failed");
  }
  const body = (await response.json().catch(() => null)) as {
    siteEntry?: Array<{ siteUrl?: unknown; permissionLevel?: unknown }>;
  } | null;
  // Google leaves the list out when it is empty, but an unreadable answer is not an empty one.
  if (!isObject(body)) throw new GscApiError("Google returned an unreadable answer.", 502, "sites_list_failed");
  const entries = Array.isArray(body.siteEntry) ? body.siteEntry : [];
  return entries
    .filter(
      (entry): entry is { siteUrl: string; permissionLevel: string } =>
        typeof entry?.siteUrl === "string" &&
        typeof entry?.permissionLevel === "string",
    )
    .map((entry) => ({
      siteUrl: entry.siteUrl,
      permissionLevel: entry.permissionLevel,
    }))
    .sort((a, b) => a.siteUrl.localeCompare(b.siteUrl));
}

/** POST /webmasters/v3/sites/{siteUrl}/searchAnalytics/query */
export async function queryGscSearchAnalytics(input: {
  accessToken: string;
  siteUrl: string;
  startDate: string;
  endDate: string;
  dimensions: readonly string[];
  rowLimit?: number;
  fetchImpl?: GoogleFetch;
}): Promise<GscPerformanceRow[]> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const encodedSite = encodeURIComponent(input.siteUrl);
  const response = await fetchImpl(
    `${GSC_API_BASE}/sites/${encodedSite}/searchAnalytics/query`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.accessToken}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        startDate: input.startDate,
        endDate: input.endDate,
        dimensions: [...input.dimensions],
        ...(input.rowLimit ? { rowLimit: input.rowLimit } : {}),
      }),
    },
  );
  if (!response.ok) {
    throw await googleApiError(response, "search_analytics_failed");
  }
  const body = (await response.json().catch(() => null)) as {
    rows?: Array<Record<string, unknown>>;
  } | null;
  if (!isObject(body)) throw new GscApiError("Google returned an unreadable answer.", 502, "search_analytics_failed");
  const rows = Array.isArray(body.rows) ? body.rows : [];
  return rows.map((row) => ({
    keys: Array.isArray(row.keys) ? row.keys.map((key) => String(key)) : [],
    clicks: typeof row.clicks === "number" ? row.clicks : 0,
    impressions: typeof row.impressions === "number" ? row.impressions : 0,
    ctr: typeof row.ctr === "number" ? row.ctr : 0,
    position: typeof row.position === "number" ? row.position : 0,
  }));
}
