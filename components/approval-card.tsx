"use client";

import { useState } from "react";

import type { ApprovalView } from "@/lib/approvals/types";

export type ApprovalCardProps = {
  actionId: string;
  summary: string;
  risk?: string | null;
  busy?: boolean;
  onApprove?: (actionId: string) => void;
  onDeny?: (actionId: string) => void;
};

const BUTTON =
  "rounded-md px-3 py-1.5 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-600 focus-visible:ring-offset-2 disabled:opacity-60";

/** json-render view: the inline approval prompt emitted by an agent spec. */
export function ApprovalCard({
  actionId,
  summary,
  risk,
  busy = false,
  onApprove,
  onDeny,
}: ApprovalCardProps) {
  return (
    <div
      aria-labelledby={`approval-${actionId}`}
      className="rounded-lg border border-amber-300 bg-amber-50 p-4"
      role="group"
    >
      <p className="text-sm font-medium text-amber-950" id={`approval-${actionId}`}>
        {summary}
      </p>
      {risk ? <p className="mt-1 text-sm text-amber-900">Risk: {risk}</p> : null}
      <div className="mt-3 flex gap-2">
        <button
          aria-busy={busy}
          className={`${BUTTON} bg-slate-900 text-white`}
          disabled={busy}
          onClick={() => onApprove?.(actionId)}
          type="button"
        >
          Approve
        </button>
        <button
          aria-busy={busy}
          className={`${BUTTON} border border-slate-300 bg-white text-slate-900`}
          disabled={busy}
          onClick={() => onDeny?.(actionId)}
          type="button"
        >
          Deny
        </button>
      </div>
    </div>
  );
}

export type ApprovalCardState = "idle" | "sending" | "error";

/** Presentational half of the workspace approval card, so states are testable. */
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
      aria-labelledby={`approval-${approval.id}-title`}
      className="rounded-lg border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3
            className="text-sm font-semibold text-slate-900"
            id={`approval-${approval.id}-title`}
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
                aria-busy={busy}
                className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 disabled:opacity-60"
                disabled={busy}
                onClick={onApprove}
                type="button"
              >
                {busy ? "Working…" : "Approve"}
              </button>
              <button
                aria-busy={busy}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-600 focus-visible:ring-offset-2 disabled:opacity-60"
                disabled={busy}
                onClick={onDeny}
                type="button"
              >
                Deny
              </button>
            </div>
            {state === "error" ? (
              <p className="text-xs text-red-700" role="alert">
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

/** Client wrapper: posts a decision to the route and reloads on success. */
export function ApprovalDecisionCard({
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
        body: JSON.stringify({ workspaceId, decision }),
        headers: { "content-type": "application/json" },
        method: "POST",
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
      onApprove={() => decide("approve")}
      onDeny={() => decide("deny")}
      state={state}
    />
  );
}
