"use client";

import { useState } from "react";

import type { ApprovalView } from "@/lib/approvals/types";

export type ApprovalCardState = "idle" | "sending" | "error";

/** Presentational half, so the states are testable without a DOM or a fetch. */
export function ApprovalCardView({
  approval,
  state,
  onApprove,
  onDeny,
}: {
  approval: ApprovalView;
  state: ApprovalCardState;
  onApprove: () => void;
  onDeny: () => void;
}) {
  const decided = approval.status !== "pending";
  const busy = state === "sending";
  return (
    <article
      className="rounded-lg border border-slate-200 bg-white p-4"
      aria-labelledby={`approval-${approval.id}-title`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3
            id={`approval-${approval.id}-title`}
            className="text-sm font-semibold text-slate-900"
          >
            {approval.provider} / {approval.action}
          </h3>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-600 sm:grid-cols-3">
            <div>
              <dt className="text-slate-500">Estimate</dt>
              <dd className="font-medium text-slate-900">
                ${approval.estimateUsd.toFixed(4)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Source</dt>
              <dd className="font-medium text-slate-900">{approval.sourceKey}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Requested</dt>
              <dd className="font-medium text-slate-900">
                {new Date(approval.requestedAt).toLocaleString()}
              </dd>
            </div>
          </dl>
          <p className="mt-2 text-xs text-slate-500">
            Status:{" "}
            <span className="font-medium text-slate-700">{approval.status}</span>
            {approval.actor ? ` by ${approval.actor}` : ""}
          </p>
        </div>

        {!decided ? (
          <div className="flex flex-col items-end gap-2">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onApprove}
                disabled={busy}
                aria-busy={busy}
                className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 disabled:opacity-60"
              >
                {busy ? "Working…" : "Approve"}
              </button>
              <button
                type="button"
                onClick={onDeny}
                disabled={busy}
                aria-busy={busy}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-600 focus-visible:ring-offset-2 disabled:opacity-60"
              >
                Deny
              </button>
            </div>
            {state === "error" ? (
              <p role="alert" className="text-xs text-red-700">
                Could not update this approval. Please try again.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div aria-live="polite" className="sr-only">
        {state === "error" ? "Update failed" : ""}
      </div>
    </article>
  );
}

export function ApprovalCard({
  approval,
  workspaceId,
}: {
  approval: ApprovalView;
  workspaceId: string;
}) {
  const [state, setState] = useState<ApprovalCardState>("idle");

  async function decide(decision: "approve" | "deny") {
    setState("sending");
    try {
      const res = await fetch(`/api/workspace/approvals/${approval.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId, decision }),
      });
      if (!res.ok) throw new Error(String(res.status));
      window.location.reload();
    } catch {
      setState("error");
    }
  }

  return (
    <ApprovalCardView
      approval={approval}
      state={state}
      onApprove={() => decide("approve")}
      onDeny={() => decide("deny")}
    />
  );
}

