/**
 * Legacy OpenNext signup URL (200 on the live site, 29 Nov baseline). The
 * candidate has one passwordless email-code entry, so the old URL redirects
 * there — invite-safe, no account is created by following a link. Temporary
 * (302): Liam can flip it to 301 at the production switch.
 */
export function GET(): Response {
  return new Response(null, { status: 302, headers: { location: "/sign-in" } });
}
