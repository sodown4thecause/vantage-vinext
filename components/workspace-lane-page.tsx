import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { z } from "zod";

import { WorkspaceAccessDenied } from "@/components/workspace-access-denied";
import { WorkspaceChat } from "@/components/workspace-chat";
import { WorkspaceFrame } from "@/components/workspace-frame";
import { ANALYTICS_EVENTS, pageVisitedProperties } from "@/lib/analytics/events";
import { storedMessagesToUIMessages } from "@/lib/chat/messages";
import { getMessageStore } from "@/lib/chat/message-store";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { loadSuggestedPrompts } from "@/lib/prompts/load";
import { authorizeWorkspace } from "@/lib/workspace/access";
import { WORKSPACE_LANES, type SavedArtifactLane } from "@/lib/workspace/lanes";
import { workspaceIdParam } from "@/lib/workspace/query";

/** Lane identity carried by each route: the GTM console has its own page. */
export type PlaceholderLane = Exclude<SavedArtifactLane, "gtm">;

export async function WorkspaceLanePage({
  lane,
  searchParams,
  renderBefore,
}: {
  lane: PlaceholderLane;
  searchParams: Promise<{ workspaceId?: string | string[] }>;
  /** Optional lane-specific content rendered above the lane chat. */
  renderBefore?: (workspaceId: string) => ReactNode;
}) {
  const params = await searchParams;
  const requested = workspaceIdParam(params.workspaceId)?.trim();
  const parsed = z.uuid().safeParse(requested);
  // A supplied id that is not a UUID is a bad link, not a landing: send it home.
  // Only an absent parameter is the post-sign-in default target, which the
  // session resolves (`?workspaceId=` is a supplied value, so it redirects).
  if (requested !== undefined && !parsed.success) redirect("/");

  const authorization = await authorizeWorkspace(parsed.success ? parsed.data : undefined);
  if (!authorization.ok) {
    // Without a session there is nothing to resolve, so the id-less landing
    // keeps its previous behaviour and sends the visitor home.
    if (requested === undefined && authorization.status === 401) redirect("/");
    return <WorkspaceAccessDenied />;
  }
  const workspaceId = authorization.workspaceId;

  const routePath =
    WORKSPACE_LANES.find((entry) => entry.key === lane)?.path ?? `/workspace/${lane}`;
  const { analytics, context } = await requestAnalytics();
  analytics?.capture(
    ANALYTICS_EVENTS.pageVisited,
    authorization.userId,
    pageVisitedProperties(routePath, workspaceId),
    context,
  );

  const initialMessages = storedMessagesToUIMessages(
    await getMessageStore().list(workspaceId),
  );

  const initialPrompts = await loadSuggestedPrompts(workspaceId, lane);

  return (
    <WorkspaceFrame workspaceId={workspaceId} active={lane}>
      {renderBefore ? (
        <div className="mb-4">{renderBefore(workspaceId)}</div>
      ) : null}
      <WorkspaceChat
        workspaceId={workspaceId}
        lane={lane}
        initialMessages={initialMessages}
        initialPrompts={initialPrompts}
      />
    </WorkspaceFrame>
  );
}
