import { getSessionUser } from "@/lib/auth/session";

/**
 * Workspace authorization, shared by every workspace route and page.
 *
 * Two backends: the in-memory one authorizes exactly one dev workspace, and the
 * Neon one resolves the session cookie and requires membership. Routes that
 * have the request pass it; server components fall back to `next/headers`.
 */
export const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

export type WorkspaceAuthorization =
  | { ok: true; userId: string }
  | { ok: false; status: 401 | 403 };

/** True only when the in-memory adapters are explicitly selected. */
export function memoryBackend(): boolean {
  try {
    if (process.env.VANTAGE_BACKEND === "memory") return true;
  } catch {}
  try {
    // Vite/vinext may expose env this way in some contexts.
    const meta = (import.meta as any).env;
    if (meta?.VANTAGE_BACKEND === "memory" || meta?.VITE_VANTAGE_BACKEND === "memory") return true;
  } catch {}
  return false;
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
  workspaceId: string,
  req?: Request,
): Promise<WorkspaceAuthorization> {
  if (memoryBackend()) {
    return workspaceId === DEV_WORKSPACE_ID
      ? { ok: true, userId: "dev-user" }
      : { ok: false, status: 403 };
  }

  const request = req ?? (await requestFromHeaders());
  if (!request) return { ok: false, status: 401 };

  const user = await getSessionUser(request);
  if (!user) return { ok: false, status: 401 };
  if (user.workspaceId !== workspaceId) return { ok: false, status: 403 };
  return { ok: true, userId: user.userId };
}
