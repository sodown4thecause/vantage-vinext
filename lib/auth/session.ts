import { getAuth } from "./server";
import { ensureWorkspaceForUser } from "./workspace";

export type SessionUser = {
  userId: string;
  email: string;
  workspaceId: string;
};

/**
 * The single place a request becomes a person. Routes and server actions call
 * this; nothing else reads the session cookie directly.
 *
 * The workspace is resolved lazily so a user created before this slice (or by a
 * path that forgot to create one) still lands somewhere valid.
 */
export async function getSessionUser(req: Request): Promise<SessionUser | null> {
  const session = await getAuth().api.getSession({ headers: req.headers });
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
