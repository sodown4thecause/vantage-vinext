"use client";

import { useCallback, useEffect, useState } from "react";
import type { SkillVersion } from "@/lib/learning/types";

const button =
  "rounded-md border border-white/15 px-3 py-1 text-xs font-medium text-neutral-200 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 disabled:opacity-60";

export type LearningPanelStatus = "loading" | "ready" | "error";

/**
 * Presentational half, so the review controls are testable without a DOM or a
 * fetch. Only proposal metadata and the proposed diff/rationale are shown —
 * never raw community evidence or exemplar contents.
 */
export function LearningPanelView({
  proposals,
  status,
  error,
  busy,
  onApprove,
  onReject,
  onPromote,
  onRollback,
}: {
  proposals: SkillVersion[];
  status: LearningPanelStatus;
  error: string | null;
  busy: string | null;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onPromote: (id: string) => void;
  onRollback: (community: string) => void;
}) {
  const activeByCommunity = new Map<string, SkillVersion>();
  for (const proposal of proposals) {
    if (proposal.status === "promoted" && !activeByCommunity.has(proposal.community)) {
      activeByCommunity.set(proposal.community, proposal);
    }
  }
  const disabled = busy !== null;
  return (
    <section aria-labelledby="learning-heading" className="mb-6 flex flex-col gap-3">
      <div>
        <h2 id="learning-heading" className="text-sm font-semibold text-white">
          Reviewed learning
        </h2>
        <p className="text-xs text-neutral-500">
          Approve, promote or roll back versioned skill diffs. Promotion requires a completed
          blind holdout eval.
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      ) : null}
      {status === "loading" ? (
        <p role="status" className="text-sm text-neutral-500">
          Loading learning proposals…
        </p>
      ) : null}
      {activeByCommunity.size > 0 ? (
        <div>
          <h3 className="text-xs font-medium text-neutral-400">Active rules</h3>
          <ul className="mt-1 flex flex-col gap-1">
            {[...activeByCommunity.values()].map((proposal) => (
              <li
                key={proposal.community}
                className="flex items-center justify-between gap-3 rounded-md border border-white/10 px-3 py-2 text-xs text-neutral-300"
              >
                <span>
                  {proposal.community} · v{proposal.version}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  aria-busy={busy === `rollback:${proposal.community}`}
                  aria-label={`Rollback active rule for ${proposal.community}`}
                  onClick={() => onRollback(proposal.community)}
                  className={button}
                >
                  Rollback
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {status === "ready" && proposals.length === 0 ? (
        <p className="text-sm text-neutral-500">No skill proposals yet.</p>
      ) : null}
      {proposals.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {proposals.map((proposal) => (
            <li key={proposal.id}>
              <article
                aria-label={`${proposal.community} version ${proposal.version}`}
                className="rounded-md border border-white/10 px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                  <span className="font-medium text-neutral-200">{proposal.community}</span>
                  <span>v{proposal.version}</span>
                  <span>{proposal.kind}</span>
                  <span>{proposal.status}</span>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-sm text-neutral-200">
                  {proposal.diff}
                </p>
                {proposal.rationale ? (
                  <p className="mt-1 text-xs text-neutral-400">
                    Rationale: {proposal.rationale}
                  </p>
                ) : null}
                {proposal.status === "proposed" ? (
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      disabled={disabled}
                      aria-busy={busy === `approve:${proposal.id}`}
                      aria-label={`Approve version ${proposal.version} for ${proposal.community}`}
                      onClick={() => onApprove(proposal.id)}
                      className={button}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-busy={busy === `reject:${proposal.id}`}
                      aria-label={`Reject version ${proposal.version} for ${proposal.community}`}
                      onClick={() => onReject(proposal.id)}
                      className={button}
                    >
                      Reject
                    </button>
                  </div>
                ) : proposal.status === "approved" ? (
                  <div className="mt-2">
                    <button
                      type="button"
                      disabled={disabled}
                      aria-busy={busy === `promote:${proposal.id}`}
                      aria-label={`Promote version ${proposal.version} for ${proposal.community}`}
                      onClick={() => onPromote(proposal.id)}
                      className={button}
                    >
                      Promote
                    </button>
                  </div>
                ) : null}
              </article>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function LearningPanel({ workspaceId }: { workspaceId: string }) {
  const [proposals, setProposals] = useState<SkillVersion[]>([]);
  const [status, setStatus] = useState<LearningPanelStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/workspace/learning/proposals?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { proposals?: SkillVersion[] };
      setProposals(Array.isArray(body.proposals) ? body.proposals : []);
      setStatus("ready");
      setError(null);
    } catch {
      setStatus((current) => (current === "loading" ? "error" : current));
      setError("Could not load learning proposals.");
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function send(key: string, url: string, init: RequestInit, failure: string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch(url, init);
      if (!res.ok) throw new Error(String(res.status));
      await load();
    } catch {
      setError(failure);
    } finally {
      setBusy(null);
    }
  }

  function decide(id: string, action: "approve" | "reject" | "promote") {
    void send(
      `${action}:${id}`,
      `/api/workspace/learning/proposals/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId, action }),
      },
      "Could not save that review action. Please try again.",
    );
  }

  function rollback(community: string) {
    void send(
      `rollback:${community}`,
      "/api/workspace/learning/rollback",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId, community }),
      },
      "Could not roll back that rule. Please try again.",
    );
  }

  return (
    <LearningPanelView
      proposals={proposals}
      status={status}
      error={error}
      busy={busy}
      onApprove={(id) => decide(id, "approve")}
      onReject={(id) => decide(id, "reject")}
      onPromote={(id) => decide(id, "promote")}
      onRollback={rollback}
    />
  );
}
