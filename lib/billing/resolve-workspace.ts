import { eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { workspaceMembers, workspaces } from "@/lib/db/schema";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Maps a Polar `external_customer_id` to our workspace. New checkouts send the
 * workspace id; legacy subscribers carry the old user id, so fall back to the
 * workspace membership lookup rather than dropping their entitlement.
 */
export async function resolveWorkspaceIdFromExternalId(
  externalId: string,
): Promise<string | undefined> {
  const id = externalId.trim();
  if (!id) return undefined;
  const db = getDb();
  if (UUID_RE.test(id)) {
    const [row] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, id))
      .limit(1);
    if (row?.id) return row.id;
  }
  const [member] = await db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, id))
    .limit(1);
  return member?.workspaceId;
}
