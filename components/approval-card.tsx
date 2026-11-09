"use client";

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

/** The inline approval prompt: the human's decision, never the agent's. */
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
