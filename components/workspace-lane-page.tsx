import { redirect } from "next/navigation";
import { z } from "zod";

import { LanePlaceholder } from "@/components/lane-placeholder";
import { WorkspaceAccessDenied } from "@/components/workspace-access-denied";
import { WorkspaceFrame } from "@/components/workspace-frame";
import { authorizeWorkspace } from "@/lib/workspace/access";
import type { SavedArtifactLane } from "@/lib/workspace/lanes";
import { workspaceIdParam } from "@/lib/workspace/query";

/** Lane identity carried by each route: the GTM console has its own page. */
export type PlaceholderLane = Exclude<SavedArtifactLane, "gtm">;

export async function WorkspaceLanePage({
  lane,
  searchParams,
}: {
  lane: PlaceholderLane;
  searchParams: Promise<{ workspaceId?: string | string[] }>;
}) {
  const params = await searchParams;
  const parsed = z.uuid().safeParse(workspaceIdParam(params.workspaceId)?.trim());
  if (!parsed.success) redirect("/");
  const workspaceId = parsed.data;

  if (!(await authorizeWorkspace(workspaceId)).ok) {
    return <WorkspaceAccessDenied />;
  }

  return (
    <WorkspaceFrame workspaceId={workspaceId} active={lane}>
      <LanePlaceholder lane={lane} />
    </WorkspaceFrame>
  );
}
