import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";

import { GscConnectionPanel } from "@/components/gsc-connection-panel";
import { WorkspaceAccessDenied } from "@/components/workspace-access-denied";
import { WorkspaceFrame } from "@/components/workspace-frame";
import {
  ANALYTICS_EVENTS,
  pageVisitedProperties,
} from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { getGscService } from "@/lib/integrations/google-search-console/service";
import { authorizeWorkspace } from "@/lib/workspace/access";
import { workspaceIdParam } from "@/lib/workspace/query";

export const metadata: Metadata = {
  title: "Google Search Console",
  robots: { index: false },
};
export const dynamic = "force-dynamic";

export default async function GoogleSearchConsolePage({
  searchParams,
}: {
  searchParams: Promise<{
    workspaceId?: string | string[];
    connected?: string | string[];
    gsc_error?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const requested = workspaceIdParam(params.workspaceId)?.trim();
  const parsed = z.uuid().safeParse(requested);
  if (requested !== undefined && !parsed.success) redirect("/");

  const authorization = await authorizeWorkspace(parsed.success ? parsed.data : undefined);
  if (!authorization.ok) {
    if (requested === undefined && authorization.status === 401) redirect("/");
    return <WorkspaceAccessDenied />;
  }
  const workspaceId = authorization.workspaceId;

  const { analytics, context } = await requestAnalytics();
  analytics?.capture(
    ANALYTICS_EVENTS.pageVisited,
    authorization.userId,
    pageVisitedProperties("/workspace/seo/google-search-console", workspaceId),
    context,
  );

  let summary = {
    connected: false,
    selectedSiteUrl: null as string | null,
    connectedAt: null as string | null,
  };
  try {
    const result = await getGscService().getSummary(
      workspaceId,
      authorization.userId,
    );
    summary = {
      connected: result.connected,
      selectedSiteUrl: result.selectedSiteUrl,
      connectedAt: result.connectedAt,
    };
  } catch (error) {
    console.error(
      "[gsc page] connection summary unavailable",
      error instanceof Error ? error.name : "UnknownError",
    );
  }

  return (
    <WorkspaceFrame workspaceId={workspaceId} active="seo">
      <section className="flex flex-col gap-6">
        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold text-slate-950">
            Google Search Console
          </h2>
          <p className="mt-2 text-sm text-slate-600">
            Connect Search Console so Vantage agents can read this workspace&apos;s
            verified properties and search performance. Access is read-only.
          </p>
          <div className="mt-4">
            <GscConnectionPanel
              workspaceId={workspaceId}
              connected={summary.connected}
              selectedSiteUrl={summary.selectedSiteUrl}
              connectedAt={summary.connectedAt}
              justConnected={workspaceIdParam(params.connected) === "1"}
              errorCode={workspaceIdParam(params.gsc_error) ?? null}
            />
          </div>
        </div>
      </section>
    </WorkspaceFrame>
  );
}
