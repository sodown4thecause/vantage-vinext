import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";

import { ANALYTICS_EVENTS, pageVisitedProperties, workspaceOpenedProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { OnboardingChat } from "@/components/onboarding/onboarding-chat";
import { WorkspaceAccessDenied } from "@/components/workspace-access-denied";
import { WorkspaceChat } from "@/components/workspace-chat";
import { WorkspaceFrame } from "@/components/workspace-frame";
import { storedMessagesToUIMessages } from "@/lib/chat/messages";
import { getMessageStore } from "@/lib/chat/message-store";
import { getGscService } from "@/lib/integrations/google-search-console/service";
import { threadUrl } from "@/lib/inbox/store";
import { readOnboarding } from "@/lib/onboarding/service";
import { onboardingGate } from "@/lib/onboarding/store";
import { loadSuggestedPrompts } from "@/lib/prompts/load";
import { authorizeWorkspace } from "@/lib/workspace/access";
import { LearningPanel } from "./learning-panel";
import { ThreadQueue } from "./thread-queue";
import { workspaceIdParam } from "@/lib/workspace/query";

export const metadata: Metadata = {
  title: "GTM workspace",
  robots: { index: false },
};
export const dynamic = "force-dynamic";

export default async function WorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string | string[]; gsc_error?: string | string[]; thread?: string | string[]; profile?: string | string[] }>;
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

  const { analytics, context } = await requestAnalytics();
  analytics?.capture(
    ANALYTICS_EVENTS.workspaceOpened,
    authorization.userId,
    workspaceOpenedProperties(workspaceId),
    context,
  );
  analytics?.capture(
    ANALYTICS_EVENTS.pageVisited,
    authorization.userId,
    pageVisitedProperties("/workspace", workspaceId),
    context,
  );

  // A new workspace starts in the onboarding chat, full screen, without the frame.
  // Edit profile opens the same chat with the saved answers.
  const editing = workspaceIdParam(params.profile) === "1";
  const onboarding = (await onboardingGate(workspaceId))
    ?? (editing ? await readOnboarding(workspaceId).catch(() => null) : null);
  if (onboarding) {
    const gsc = await getGscService().getSummary(workspaceId, authorization.userId).catch(() => null);
    return (
      <OnboardingChat
        workspaceId={workspaceId}
        initialState={onboarding}
        gsc={{ connected: gsc?.connected ?? false, selectedSiteUrl: gsc?.selectedSiteUrl ?? null }}
        gscError={workspaceIdParam(params.gsc_error) ?? null}
      />
    );
  }

  // "Ask Vantage about this" in the inbox links here with a thread id.
  const thread = z.uuid().safeParse(workspaceIdParam(params.thread));
  const [stored, initialPrompts, askedUrl] = await Promise.all([
    getMessageStore().list(workspaceId),
    loadSuggestedPrompts(workspaceId, "gtm"),
    thread.success ? threadUrl(workspaceId, thread.data).catch(() => null) : null,
  ]);
  const initialMessages = storedMessagesToUIMessages(stored);

  return (
    <WorkspaceFrame workspaceId={workspaceId} active="gtm">
      <ThreadQueue workspaceId={workspaceId} />
      <LearningPanel workspaceId={workspaceId} />
      <WorkspaceChat
        workspaceId={workspaceId}
        lane="gtm"
        initialMessages={initialMessages}
        initialPrompts={initialPrompts}
        initialInput={askedUrl ? `Should I answer this thread, and what could I add? ${askedUrl}` : ""}
      />
    </WorkspaceFrame>
  );
}
