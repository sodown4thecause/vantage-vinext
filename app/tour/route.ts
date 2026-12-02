/**
 * Legacy /tour (workspace tour) never moved over; the candidate's public
 * product demo is the worked example on the home page. Redirect, not 404.
 */
export function GET(): Response {
  return new Response(null, {
    status: 302,
    headers: { location: "/#example" },
  });
}
