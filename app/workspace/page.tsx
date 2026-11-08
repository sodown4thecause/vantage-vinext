import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getScanService } from "@/lib/scan";
import type { ScanStatus } from "@/lib/scan/types";

import { ScanButton } from "./scan-button";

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
 * Slice 2 vertical slice: the console's first-scan surface. Data comes through
 * lib/scan's ScanService, so Slice 3 swaps Neon in without changing this page.
 */
export default async function WorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string }>;
}) {
  const params = await searchParams;
  const parsed = z.uuid().safeParse(params.workspaceId?.trim());
  if (!parsed.success) redirect("/");
  const workspaceId = parsed.data;

  const service = getScanService();
  if (!(await service.authorize(workspaceId)).ok) {
    return (
      <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
        <p role="alert" className="text-red-700">
          Unable to load this workspace.
        </p>
      </main>
    );
  }

  const status = await service.getFirstScanStatus(workspaceId);
  const run = status.run;

  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <section className="mx-auto flex max-w-3xl flex-col gap-6">
        <h1 className="text-3xl font-semibold">GTM workspace</h1>

        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 className="text-lg font-semibold">First scan</h2>
            <ScanButton workspaceId={workspaceId} />
          </div>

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

          <p className="mt-4 text-sm text-slate-600">{status.reason}</p>
          <p className="mt-2 text-sm text-slate-500">
            Next scan: {new Date(status.nextScanAt).toUTCString()}
          </p>
        </div>
      </section>
    </main>
  );
}
