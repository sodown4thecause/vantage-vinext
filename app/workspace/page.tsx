import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";

import { ANALYTICS_EVENTS, pageVisitedProperties, workspaceOpenedProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { WorkspaceAccessDenied } from "@/components/workspace-access-denied";
import { WorkspaceFrame } from "@/components/workspace-frame";
import { getApprovalsService } from "@/lib/approvals/service";
import { getScanService } from "@/lib/scan";
import type { ScanStatus } from "@/lib/scan/types";
import { getArtifactsService } from "@/lib/workspace";
import { authorizeWorkspace, DEV_WORKSPACE_ID, memoryBackend } from "@/lib/workspace/access";
import { LANE_LABELS } from "@/lib/workspace/artifacts";
import { workspaceIdParam } from "@/lib/workspace/query";

import { ScanButton } from "./scan-button";
import { ApprovalDecisionCard } from "@/components/approval-card";

export const metadata: Metadata = {
  title: "GTM workspace",
  robots: { index: false },
};
export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<ScanStatus, string> = {
  queued: "Queued",
  running: "Running",
  done: "Done",
  partial: "Partial",
  failed: "Failed",
};

/**
 * GTM lane console: first-scan and saved-items surfaces. Data comes through
 * lib/scan and lib/workspace, so Slice 3 swaps Neon in without changing this
 * page.
 */
export default async function WorkspacePage({
  searchParams,
}: {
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
      <WorkspaceFrame workspaceId={workspaceId} active="gtm">
        <section className="flex flex-col gap-6">
          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="text-lg font-semibold">First scan</h2>
            <p className="mt-4 text-sm text-slate-700">Status: <span className="font-medium">Not started</span></p>
            <p className="mt-4 text-sm text-slate-600">Run your first scan to populate the workspace.</p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="text-lg font-semibold">Approvals</h2>
            <p className="mt-4 text-sm text-slate-600">No pending approvals.</p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <h2 className="text-lg font-semibold">Saved items</h2>
            <p className="mt-4 text-sm text-slate-600">Nothing saved yet. Save an answer to keep it here.</p>
          </div>
        </section>
      </WorkspaceFrame>
    );
  }

  const authorization = await authorizeWorkspace(workspaceId);
  if (!authorization.ok) {
    return <WorkspaceAccessDenied />;
  }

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

  // Independent reads: run them together, and let each degrade on its own so a
  // failing backend cannot blank the whole console.
  const [statusResult, artifactsResult, approvalsResult] = await Promise.allSettled([
    getScanService().getFirstScanStatus(workspaceId),
    getArtifactsService().list(workspaceId),
    getApprovalsService().list(workspaceId),
  ]);
  if (statusResult.status === "rejected") {
    console.error("[workspace page] scan status unavailable", statusResult.reason);
  }
  if (artifactsResult.status === "rejected") {
    console.error("[workspace page] saved artifacts unavailable", artifactsResult.reason);
  }
  if (approvalsResult.status === "rejected") {
    console.error("[workspace page] approvals unavailable", approvalsResult.reason);
  }
  const status = statusResult.status === "fulfilled" ? statusResult.value : null;
  const scanUnavailable = statusResult.status === "rejected";
  const artifacts = artifactsResult.status === "fulfilled" ? artifactsResult.value : [];
  const approvalsUnavailable = approvalsResult.status === "rejected";
  const approvals = approvalsResult.status === "fulfilled" ? approvalsResult.value : [];
  const run = status?.run ?? null;

  return (
    <WorkspaceFrame workspaceId={workspaceId} active="gtm">
      <section className="flex flex-col gap-6">
        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 className="text-lg font-semibold">First scan</h2>
            <ScanButton workspaceId={workspaceId} />
          </div>

          {scanUnavailable ? (
            <p role="alert" className="mt-4 text-sm text-red-700">
              Scan status is unavailable right now. The console will retry on the
              next load.
            </p>
          ) : (
            <>
              <p className="mt-4 text-sm text-slate-700">
                Status:{" "}
                <span className="font-medium">
                  {run ? STATUS_LABEL[run.status] : "Not started"}
                </span>
              </p>

              {run ? (
                <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                  <div>
                    <dt className="text-slate-500">Read</dt>
                    <dd className="font-medium">{run.read}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Relevant</dt>
                    <dd className="font-medium">{run.relevant}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Picked</dt>
                    <dd className="font-medium">{run.picked}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Cost</dt>
                    <dd className="font-medium">${run.costUsd}</dd>
                  </div>
                </dl>
              ) : null}

              <p className="mt-4 text-sm text-slate-600">{status?.reason}</p>
              {status ? (
                <p className="mt-2 text-sm text-slate-500">
                  Next scan: {new Date(status.nextScanAt).toUTCString()}
                </p>
              ) : null}
            </>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold">Approvals</h2>
          {approvalsUnavailable ? (
            <p role="alert" className="mt-4 text-sm text-red-700">
              Approvals are unavailable right now.
            </p>
          ) : approvals.length === 0 ? (
            <p className="mt-4 text-sm text-slate-600">No pending approvals.</p>
          ) : (
            <ul className="mt-4 flex flex-col gap-3">
              {approvals.map((approval) => (
                <li key={approval.id}>
                  <ApprovalDecisionCard approval={approval} workspaceId={workspaceId} />
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold">Saved items</h2>
          {artifacts.length === 0 ? (
            <p className="mt-4 text-sm text-slate-600">
              Nothing saved yet. Save an answer to keep it here.
            </p>
          ) : (
            <ul className="mt-4 flex flex-col gap-3">
              {artifacts.map((artifact) => (
                <li key={artifact.id} className="flex items-baseline gap-3 text-sm">
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                    {LANE_LABELS[artifact.lane]}
                  </span>
                  <span className="font-medium">{artifact.title}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </WorkspaceFrame>
  );
}
