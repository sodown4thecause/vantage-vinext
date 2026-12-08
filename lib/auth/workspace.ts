import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isInvitedEmail, isInviteRequired } from "./invite";

/**
 * Every signed-in human owns exactly one workspace in this slice.
 *
 * One statement, because the HTTP driver has no interactive transactions: the
 * membership insert is the guard (`on conflict (user_id) do nothing`, backed by
 * `workspace_members_user_unique`), and a concurrent first sign-in that loses
 * the race is retried once.
 *
 * shortcut: one workspace per user; drop the unique index when multi-workspace
 * accounts arrive.
 */
export async function ensureWorkspaceForUser(
  userId: string,
  email: string,
): Promise<string> {
  // Defense in depth for the invite gate (lib/auth/invite.ts): a session
  // that exists by other means must not be able to self-provision a
  // workspace while the gate is on. Fails closed, before any DB statement.
  const inviteRequired = isInviteRequired(process.env.INVITE_REQUIRED);
  if (
    inviteRequired &&
    !isInvitedEmail(email, process.env.SIGNUP_ALLOWLIST, inviteRequired)
  ) {
    throw new Error(
      "workspace provisioning refused: email is not on the signup allowlist",
    );
  }

  const local =
    email.split("@")[0]?.toLowerCase().replace(/[^a-z0-9._-]/g, "") ||
    "workspace";
  const name = local;
  const slug = `${local}-${crypto.randomUUID().slice(0, 6)}`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await getDb().execute(sql`
      with existing as (
        select workspace_id from workspace_members
        where user_id = ${userId}
        order by created_at, workspace_id
        limit 1
      ), created as (
        insert into workspaces (name, slug)
        select ${name}, ${slug}
        where not exists (select 1 from existing)
        returning id
      ), member as (
        insert into workspace_members (workspace_id, user_id, role)
        select id, ${userId}, 'owner' from created
        on conflict (user_id) do nothing
        returning workspace_id
      )
      select workspace_id from member
      union all
      select workspace_id from existing
      limit 1
    `);

    const rows = (result as { rows?: Array<Record<string, unknown>> }).rows ??
      (result as unknown as Array<Record<string, unknown>>);
    const workspaceId = rows?.[0]?.workspace_id;
    if (typeof workspaceId === "string") return workspaceId;
  }

  throw new Error("could not resolve a workspace for this user");
}
