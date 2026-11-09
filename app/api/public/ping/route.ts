/**
 * Guarded no-cost probe used only to prove the public guard in tests/staging.
 *
 * Fail closed: 404 unless `ENABLE_PUBLIC_PING` is exactly "true". Never gate on
 * `NODE_ENV` — staging is a production build too. Set the flag only in
 * tests/staging, never in production.
 *
 * shortcut: env gate only; the OpenNext baseline also rate-limits via
 * guardPublicRequest (per visitor per day). Add that when a public route
 * carries real cost.
 */
export function POST(): Response {
  if (process.env.ENABLE_PUBLIC_PING !== "true") {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  return Response.json({ ok: true });
}
