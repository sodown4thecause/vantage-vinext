/**
 * Legacy /launch (launch-destination catalog) has no candidate equivalent
 * yet. Redirect to the home page — an intentional free-pilot answer, not a
 * silent 404 for every existing public link.
 */
export function GET(): Response {
  return new Response(null, { status: 302, headers: { location: "/" } });
}
