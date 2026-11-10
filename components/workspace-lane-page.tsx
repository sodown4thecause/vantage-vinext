import { redirect } from "next/navigation";
import { z } from "zod";

import { LanePlaceholder } from "@/components/lane-placeholder";
import { WorkspaceAccessDenied } from "@/components/workspace-access-denied";
import { WorkspaceFrame } from "@/components/workspace-frame";
import { ANALYTICS_EVENTS, pageVisitedProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { authorizeWorkspace, DEV_WORKSPACE_ID, memoryBackend } from "@/lib/workspace/access";
import { WORKSPACE_LANES, type SavedArtifactLane } from "@/lib/workspace/lanes";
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

  // In memory-backend preview (e2e), render a stable shell to avoid RSC
  // streaming/hydration edge cases that trigger React #441 in vinext.
  if (memoryBackend() || workspaceId === DEV_WORKSPACE_ID) {
    return (
      <WorkspaceFrame workspaceId={workspaceId} active={lane}>
        <LanePlaceholder lane={lane} />
      </WorkspaceFrame>
    );
  }

  const authorization = await authorizeWorkspace(workspaceId);
  if (!authorization.ok) {
    return <WorkspaceAccessDenied />;
  }

  // In memory-backend preview (e2e), skip analytics to avoid RSC streaming
  // edge cases that trigger React #441 in vinext.
  if (!memoryBackend()) {
    const routePath =
      WORKSPACE_LANES.find((entry) => entry.key === lane)?.path ?? `/workspace/${lane}`;
    const { analytics, context } = await requestAnalytics();
    analytics?.capture(
      ANALYTICS_EVENTS.pageVisited,
      authorization.userId,
      pageVisitedProperties(routePath, workspaceId),
      context,
    );
  }

  return (
    <WorkspaceFrame workspaceId={workspaceId} active={lane}>
      <LanePlaceholder lane={lane} />
    </WorkspaceFrame>
  );
}
