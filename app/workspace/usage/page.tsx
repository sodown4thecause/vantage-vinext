import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";

import { UsageSummary } from "@/components/usage/usage-summary";
import { WorkspaceAccessDenied } from "@/components/workspace-access-denied";
import { WorkspaceFrame } from "@/components/workspace-frame";
import { ANALYTICS_EVENTS, pageVisitedProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { monthlyUsage } from "@/lib/billing/provider-usage";
import { authorizeWorkspace } from "@/lib/workspace/access";
import { workspaceIdParam } from "@/lib/workspace/query";

export const metadata: Metadata = {
  title: "Usage",
  robots: { index: false },
};
export const dynamic = "force-dynamic";

export default async function UsagePage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string | string[] }>;
}) {
  const requested = workspaceIdParam((await searchParams).workspaceId)?.trim();
  const parsed = z.uuid().safeParse(requested);
  // Same access rules as the other workspace pages (components/workspace-lane-page.tsx).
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
    pageVisitedProperties("/workspace/usage", workspaceId),
    context,
  );

  const now = new Date();
  const month = now.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const lines = await monthlyUsage(workspaceId, now).catch(() => null);

  return (
    <WorkspaceFrame workspaceId={workspaceId} active="usage">
      <UsageSummary lines={lines} month={month} />
    </WorkspaceFrame>
  );
}
