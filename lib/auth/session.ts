export type SessionUser = {
  userId: string;
  email: string;
  workspaceId: string;
};

import { getAuth } from "./server";
import { ensureWorkspaceForUser } from "./workspace";

async function sessionFromHeaders(headers: Headers): Promise<SessionUser | null> {
  let session: Awaited<ReturnType<ReturnType<typeof getAuth>["api"]["getSession"]>>;
  try {
    session = await getAuth().api.getSession({ headers });
  } catch (error) {
    // No auth backend (e.g. a preview Worker without DATABASE_URL) must read as
    // "signed out", not as a 500: every caller denies on null. Discovered by the
    // browser E2E suite, which saw workspace routes crash instead of rendering
    // their fail-closed state.
    console.error("session lookup failed", error);
    return null;
  }
  if (!session?.user?.email) return null;

  const workspaceId = await ensureWorkspaceForUser(
    session.user.id,
    session.user.email,
  );

  return {
    userId: session.user.id,
    email: session.user.email,
    workspaceId,
  };
}

/**
 * The single place a request becomes a person. Routes and server actions call
 * this; nothing else reads the session cookie directly.
 *
 * The workspace is resolved lazily so a user created before this slice (or by a
 * path that forgot to create one) still lands somewhere valid.
 */
export async function getSessionUser(req: Request): Promise<SessionUser | null> {
  return sessionFromHeaders(req.headers);
}

/**
 * Server-component and server-action variant: the cookie jar comes from
 * `next/headers` instead of a route's `Request`.
 */
export async function getCurrentSessionUser(): Promise<SessionUser | null> {
  const { headers } = await import("next/headers");
  return sessionFromHeaders(await headers());
}
