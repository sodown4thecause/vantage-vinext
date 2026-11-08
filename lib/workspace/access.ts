/**
 * Workspace authorization, shared by every workspace route and page.
 *
 * No Neon Auth wiring yet (Slice 3). The in-memory backend authorizes exactly
 * one dev workspace; the default fails closed with 401 because there is no
 * session to verify. Routes decide how to surface that: artifacts returns the
 * status, first-scan collapses it to 404 so it cannot be used to enumerate.
 */
export const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

export type WorkspaceAuthorization =
  | { ok: true; userId: string }
  | { ok: false; status: 401 | 403 };

/** True only when the in-memory adapters are explicitly selected. */
export function memoryBackend(): boolean {
  return process.env.VANTAGE_BACKEND === "memory";
}

export async function authorizeWorkspace(
  workspaceId: string,
): Promise<WorkspaceAuthorization> {
  if (!memoryBackend()) return { ok: false, status: 401 };
  return workspaceId === DEV_WORKSPACE_ID
    ? { ok: true, userId: "dev-user" }
    : { ok: false, status: 403 };
}
