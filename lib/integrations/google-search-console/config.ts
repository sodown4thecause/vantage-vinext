import { GscConfigError } from "./errors";

export const GSC_SCOPE =
  "https://www.googleapis.com/auth/webmasters.readonly";

export const GSC_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GSC_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GSC_API_BASE = "https://www.googleapis.com/webmasters/v3";

export const GSC_ROUTE_PREFIX = "/api/integrations/google-search-console";
export const GSC_CALLBACK_PATH = `${GSC_ROUTE_PREFIX}/callback`;
export const GSC_OAUTH_STATE_COOKIE = "vantage_gsc_oauth_state";
export const GSC_OAUTH_STATE_TTL_SECONDS = 600;
export const GSC_SEO_PAGE_PATH = "/workspace/seo/google-search-console";
/** Where the browser goes after connecting, by the sealed return target. */
export const GSC_RETURN_PATHS = { onboarding: "/workspace", seo: GSC_SEO_PAGE_PATH } as const;

export type GscEnv = Record<string, string | undefined>;

export function gscClientCredentials(
  env: GscEnv = process.env,
): { clientId: string; clientSecret: string } {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new GscConfigError(
      "GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are not configured.",
    );
  }
  return { clientId, clientSecret };
}

export function gscTokenEncryptionKey(env: GscEnv = process.env): string {
  const key = env.GSC_TOKEN_ENCRYPTION_KEY?.trim();
  if (!key) {
    throw new GscConfigError("GSC_TOKEN_ENCRYPTION_KEY is not configured.");
  }
  return key;
}

/** Stable across connect and callback: env override, else the request origin. */
export function gscRedirectUri(
  requestUrl: string,
  env: GscEnv = process.env,
): string {
  const configured = env.GSC_OAUTH_REDIRECT_URI?.trim();
  if (configured) return configured;
  return new URL(GSC_CALLBACK_PATH, new URL(requestUrl).origin).toString();
}
