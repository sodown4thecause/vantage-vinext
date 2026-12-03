import { neonConfig } from "@neondatabase/serverless";

const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "db.localtest.me"]);

/**
 * Routes `@neondatabase/serverless` HTTP queries to a local Neon HTTP proxy
 * (e.g. `http://127.0.0.1:4444/sql`) when `NEON_LOCAL_FETCH_ENDPOINT` is set.
 * Restricted to loopback hosts so test credentials can never be sent remotely.
 */
export function configureLocalNeonFetch(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.NEON_LOCAL_FETCH_ENDPOINT?.trim();
  if (!raw) return false;

  const parsed = new URL(raw);
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !ALLOWED_LOOPBACK_HOSTS.has(parsed.hostname)
  ) {
    throw new Error(
      `NEON_LOCAL_FETCH_ENDPOINT must be an http(s) loopback URL (got ${parsed.origin})`,
    );
  }

  neonConfig.fetchEndpoint = raw;
  return true;
}
