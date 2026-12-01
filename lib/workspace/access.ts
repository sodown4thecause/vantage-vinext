import { getSessionUser } from "@/lib/auth/session";

/**
 * Workspace authorization, shared by every workspace route and page.
 *
 * Two backends: the in-memory one authorizes exactly one dev workspace, and the
 * Neon one resolves the session cookie and requires membership. Routes that
 * have the request pass it; server components fall back to `next/headers`.
 *
 * `workspaceId` is optional because `safeNext`'s default post-sign-in target is
 * `/workspace` with no id: the client cannot know the caller's workspace, so the
 * page asks this function to resolve it from the session instead of redirecting
 * the user to the marketing home page. This is the session's own membership,
 * not a bypass: no session is 401, and an explicit id must still match.
 */
export const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

export type WorkspaceAuthorization =
  | { ok: true; userId: string; workspaceId: string }
  | { ok: false; status: 401 | 403 };

/** True only when the in-memory adapters are explicitly selected. */
export function memoryBackend(): boolean {
  return process.env.VANTAGE_BACKEND === "memory";
}

export async function requestFromHeaders(): Promise<Request | null> {
  try {
    // Imported lazily so route tests that pass a Request never load it.
    const { headers } = await import("next/headers");
    const incoming = await headers();
    return new Request("http://localhost/", { headers: new Headers(incoming) });
  } catch {
    return null;
  }
}

export async function authorizeWorkspace(
  workspaceId?: string,
  req?: Request,
): Promise<WorkspaceAuthorization> {
  if (memoryBackend()) {
    if (workspaceId !== undefined && workspaceId !== DEV_WORKSPACE_ID) {
      return { ok: false, status: 403 };
    }
    return { ok: true, userId: "dev-user", workspaceId: DEV_WORKSPACE_ID };
  }

  const request = req ?? (await requestFromHeaders());
  if (!request) return { ok: false, status: 401 };

  const user = await getSessionUser(request);
  if (!user) return { ok: false, status: 401 };
  // Only an absent id is the post-sign-in landing. An empty string is a value
  // the caller supplied, and every supplied value has to match, so `?workspaceId=`
  // is rejected here exactly like any other non-matching id.
  if (workspaceId === undefined) {
    return { ok: true, userId: user.userId, workspaceId: user.workspaceId };
  }
  if (user.workspaceId !== workspaceId) return { ok: false, status: 403 };
  return { ok: true, userId: user.userId, workspaceId };
}
