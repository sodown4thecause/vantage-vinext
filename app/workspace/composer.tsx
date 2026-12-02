"use client";

import { useState } from "react";
import type { ContentRecommendation } from "@/lib/workflows/content-ledger";

import {
  WORKFLOWS,
  type WorkflowEntry,
  type WorkflowKey,
  type WorkflowStartResult,
} from "@/lib/workflows/catalog";

export type ComposerState = "idle" | "starting" | "error";

/**
 * Pure decision for the fetch half, testable without a DOM: a dispatched
 * workflow reloads the console (the scan section shows progress), a pending
 * specialist shows its honest note inline.
 */
export function nextComposerAction(
  body: WorkflowStartResult,
): { kind: "reload" } | { kind: "note"; note: string } |
   { kind: "recommendation"; recommendation: ContentRecommendation } {
  if (body.ok && body.outcome === "recommended") {
    return { kind: "recommendation", recommendation: body.recommendation };
  }
  if (body.ok && body.outcome === "pending_specialist") {
    return { kind: "note", note: body.note };
  }
  return { kind: "reload" };
}

/** Presentational half, so the states are testable without a DOM or a fetch. */
export function WorkflowComposerView({
  workflows,
  state,
  note,
  recommendation,
  onStart,
}: {
  workflows: readonly WorkflowEntry[];
  state: ComposerState;
  note: string | null;
  recommendation?: ContentRecommendation | null;
  onStart: (workflow: WorkflowKey) => void;
}) {
  const busy = state === "starting";
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-lg font-semibold">Ask your workspace</h2>
      <p className="mt-1 text-sm text-slate-600">
        Tap a question to start that workflow.
      </p>
      <ul className="mt-4 flex flex-col gap-2">
        {workflows.map((workflow) => (
          <li key={workflow.key}>
            <button
              type="button"
              onClick={() => onStart(workflow.key)}
              disabled={busy}
              aria-busy={busy}
              className="flex w-full items-center justify-between gap-3 rounded-md border border-slate-200 px-4 py-3 text-left text-sm font-medium text-slate-900 hover:border-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:opacity-60"
            >
              <span>{workflow.question}</span>
              {workflow.status === "pending_specialist" ? (
                <span className="whitespace-nowrap rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                  Coming soon
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
      {busy ? (
        <p role="status" className="mt-3 text-sm text-slate-600">
          Starting…
        </p>
      ) : null}
      {note ? (
        <p role="status" className="mt-3 text-sm text-slate-700">
          {note}
        </p>
      ) : null}
      {recommendation ? (
        <div role="status" className="mt-3 text-sm text-slate-700">
          <p>{recommendation.message}</p>
          {recommendation.provenance.map(citation => (
            <a
              key={citation.ledgerEntryId}
              href={citation.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-block rounded bg-slate-100 px-2 py-1 underline"
            >
              {citation.label}
            </a>
          ))}
        </div>
      ) : null}
      {state === "error" ? (
        <p role="alert" className="mt-3 text-sm text-red-700">
          Could not start the workflow. Please try again.
        </p>
      ) : null}
    </div>
  );
}

export function WorkflowComposer({ workspaceId }: { workspaceId: string }) {
  const [state, setState] = useState<ComposerState>("idle");
  const [note, setNote] = useState<string | null>(null);

  const [recommendation, setRecommendation] = useState<ContentRecommendation | null>(null);

  async function start(workflow: WorkflowKey) {
    setState("starting");
    setNote(null);
    setRecommendation(null);
    try {
      const res = await fetch("/api/workspace/orchestrator", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId, workflow }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const action = nextComposerAction(
        (await res.json()) as WorkflowStartResult,
      );
      if (action.kind === "note") {
        setNote(action.note);
        setState("idle");
        return;
      }
      if (action.kind === "recommendation") {
        setRecommendation(action.recommendation);
        setState("idle");
        return;
      }
      // Dispatched: reload so the console's scan section shows the new run.
      window.location.reload();
    } catch {
      setState("error");
    }
  }

  return (
    <WorkflowComposerView
      workflows={WORKFLOWS}
      state={state}
      note={note}
      recommendation={recommendation}
      onStart={start}
    />
  );
}
