"use client";

import { useId, useRef, useState } from "react";
import type { ContentRecommendation } from "@/lib/workflows/content-ledger";

import { LearnedFromYouPill } from "@/components/learned-from-you-pill";
import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";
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

/** What the founder types to redirect a recommendation. */
export type CorrectionForm = { topic: string; summary: string; sourceUrl: string };

export type CorrectionState = "idle" | "saving" | "error" | "saved";

/** The ledger append body for a founder correction (the ledger route's strict schema). */
export type CorrectionRequest = {
  workspaceId: string;
  kind: "correction";
  writtenBy: "founder";
  topic: string;
  summary: string;
  sourceUrl: string;
  supersedesId?: string;
};

/** Which hop failed: the ledger append (`save`) or the Door 3 re-run (`refresh`). */
export class CorrectionSubmitError extends Error {
  constructor(readonly stage: "save" | "refresh") {
    super(`Correction ${stage} failed`);
  }
}

/** A blank correction, prefilled with the topic the recommendation is about. */
export function emptyCorrection(recommendation?: ContentRecommendation | null): CorrectionForm {
  return { topic: recommendation?.topic ?? "", summary: "", sourceUrl: "" };
}

/**
 * Pure decision for the correction form: the exact body the ledger route
 * accepts, or the first problem with the founder's input. Nothing is sent on a
 * problem, and a non-http(s) source link never leaves the browser.
 */
export function buildCorrectionRequest(
  args: { workspaceId: string; recommendation: ContentRecommendation; form: CorrectionForm },
): { ok: true; body: CorrectionRequest } | { ok: false; error: string } {
  const topic = args.form.topic.trim();
  if (!topic) return { ok: false, error: "Add a topic the correction is about." };
  const summary = args.form.summary.trim();
  if (!summary) return { ok: false, error: "Add what the recommendation should say instead." };
  const source = parseSafeHttpUrl(args.form.sourceUrl);
  if (!source) return { ok: false, error: "The source link must be an http(s) URL." };
  return {
    ok: true,
    body: {
      workspaceId: args.workspaceId,
      kind: "correction",
      writtenBy: "founder",
      topic,
      summary,
      sourceUrl: source.href,
      // Only a competitor pivot recorded a decision; the ledger takes supersession as optional.
      ...(args.recommendation.decisionId ? { supersedesId: args.recommendation.decisionId } : {}),
    },
  };
}

/**
 * Wires one correction: append it to the ledger, then re-run Door 3 exactly as
 * tapping the chip does, so the founder sees the redirect without a reload.
 * `fetcher` is injected so the wiring is testable against the real route handlers.
 */
export async function submitCorrection(
  fetcher: typeof fetch,
  body: CorrectionRequest,
): Promise<ContentRecommendation> {
  async function post(stage: "save" | "refresh", path: string, payload: object) {
    try {
      return await fetcher(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      throw new CorrectionSubmitError(stage);
    }
  }
  const saved = await post("save", "/api/workspace/ledger", body);
  if (!saved.ok) throw new CorrectionSubmitError("save");
  const refreshed = await post("refresh", "/api/workspace/orchestrator", {
    workspaceId: body.workspaceId,
    workflow: "content",
  });
  if (!refreshed.ok) throw new CorrectionSubmitError("refresh");
  let result: WorkflowStartResult;
  try {
    result = (await refreshed.json()) as WorkflowStartResult;
  } catch {
    throw new CorrectionSubmitError("refresh");
  }
  const action = nextComposerAction(result);
  if (action.kind !== "recommendation") throw new CorrectionSubmitError("refresh");
  return action.recommendation;
}

/** The one honest message for a failed submit: a saved correction is never reported as unsaved. */
export function correctionFailureMessage(error: unknown): string {
  return error instanceof CorrectionSubmitError && error.stage === "refresh"
    ? "Your correction is saved, but the recommendation could not be refreshed. Tap the question again to see it."
    : "Could not save your correction. Please try again.";
}

export type CorrectionProps = {
  form: CorrectionForm;
  state: CorrectionState;
  /** The message shown with the error state. */
  error: string | null;
  onEdit: (form: CorrectionForm) => void;
  onSubmit: () => void;
};

const FIELD =
  "mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2";

/** The inline founder correction form, kept out of the recommendation's live region. */
function CorrectionForm({ form, state, error, onEdit, onSubmit }: CorrectionProps) {
  const id = useId();
  const topicId = `${id}-topic`;
  const summaryId = `${id}-summary`;
  const urlId = `${id}-url`;
  const saving = state === "saving";
  return (
    <form
      aria-labelledby={`${id}-title`}
      className="mt-4 border-t border-slate-200 pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <h3 id={`${id}-title`} className="text-sm font-semibold text-slate-900">
        Redirect this recommendation
      </h3>
      <div className="mt-3 flex flex-col gap-3">
        <div>
          <label htmlFor={topicId} className="text-sm font-medium text-slate-700">
            Topic
          </label>
          <input
            id={topicId}
            name="topic"
            type="text"
            disabled={saving}
            value={form.topic}
            onChange={(event) => onEdit({ ...form, topic: event.target.value })}
            className={FIELD}
          />
        </div>
        <div>
          <label htmlFor={summaryId} className="text-sm font-medium text-slate-700">
            Your correction
          </label>
          <textarea
            id={summaryId}
            name="summary"
            rows={3}
            disabled={saving}
            value={form.summary}
            onChange={(event) => onEdit({ ...form, summary: event.target.value })}
            className={FIELD}
          />
        </div>
        <div>
          <label htmlFor={urlId} className="text-sm font-medium text-slate-700">
            Source link
          </label>
          <p id={`${urlId}-hint`} className="text-xs text-slate-500">
            An http(s) link that backs your correction, such as a doc, issue or thread.
          </p>
          <input
            id={urlId}
            name="sourceUrl"
            type="url"
            disabled={saving}
            aria-describedby={`${urlId}-hint`}
            value={form.sourceUrl}
            onChange={(event) => onEdit({ ...form, sourceUrl: event.target.value })}
            className={FIELD}
          />
        </div>
      </div>
      <button
        type="submit"
        aria-busy={saving}
        disabled={saving}
        className="mt-3 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:opacity-60"
      >
        {saving ? "Saving…" : "Save correction"}
      </button>
      {state === "error" && error ? (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}
      {state === "saved" ? (
        <p role="status" className="mt-2 text-sm text-emerald-700">
          Saved. The recommendation now follows your correction.
        </p>
      ) : null}
    </form>
  );
}

/** Presentational half, so the states are testable without a DOM or a fetch. */
export function WorkflowComposerView({
  workflows,
  state,
  note,
  recommendation,
  correction,
  onStart,
}: {
  workflows: readonly WorkflowEntry[];
  state: ComposerState;
  note: string | null;
  recommendation?: ContentRecommendation | null;
  /** Omit to show the recommendation without the correction form. */
  correction?: CorrectionProps;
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
        <>
          <div role="status" className="mt-3 text-sm text-slate-700">
            <p>{recommendation.message}</p>
            {recommendation.provenance.map((citation) => (
              <LearnedFromYouPill key={citation.ledgerEntryId} citation={citation} />
            ))}
          </div>
          {correction ? <CorrectionForm {...correction} /> : null}
        </>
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
  const [correction, setCorrection] = useState<CorrectionForm>(emptyCorrection);
  const [correctionState, setCorrectionState] = useState<CorrectionState>("idle");
  const [correctionError, setCorrectionError] = useState<string | null>(null);
  const requestGenRef = useRef(0);

  /** A new recommendation replaces the one on screen and resets the form around its topic. */
  function show(next: ContentRecommendation) {
    setRecommendation(next);
    setCorrection(emptyCorrection(next));
    setCorrectionState("idle");
    setCorrectionError(null);
  }

  async function start(workflow: WorkflowKey) {
    const gen = ++requestGenRef.current;
    setState("starting");
    setNote(null);
    setRecommendation(null);
    try {
      const res = await fetch("/api/workspace/orchestrator", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId, workflow }),
      });
      if (gen !== requestGenRef.current) return;
      if (!res.ok) throw new Error(String(res.status));
      const action = nextComposerAction(
        (await res.json()) as WorkflowStartResult,
      );
      if (gen !== requestGenRef.current) return;
      if (action.kind === "note") {
        setNote(action.note);
        setState("idle");
        return;
      }
      if (action.kind === "recommendation") {
        show(action.recommendation);
        setState("idle");
        return;
      }
      // Dispatched: reload so the console's scan section shows the new run.
      window.location.reload();
    } catch {
      if (gen !== requestGenRef.current) return;
      setState("error");
    }
  }

  /** Saves the founder's redirect, then shows the recommendation that follows from it. */
  async function saveCorrection() {
    if (!recommendation || correctionState === "saving") return;
    const request = buildCorrectionRequest({ workspaceId, recommendation, form: correction });
    if (!request.ok) {
      setCorrectionState("error");
      setCorrectionError(request.error);
      return;
    }
    const gen = ++requestGenRef.current;
    setCorrectionState("saving");
    setCorrectionError(null);
    try {
      const refreshed = await submitCorrection(fetch, request.body);
      if (gen !== requestGenRef.current) return;
      setRecommendation(refreshed);
      setCorrection(emptyCorrection(refreshed));
      setCorrectionState("saved");
    } catch (error) {
      if (gen !== requestGenRef.current) return;
      // If append succeeded and only the refresh failed, clear the draft so
      // clicking again cannot accidentally double-post the saved correction.
      if (error instanceof CorrectionSubmitError && error.stage === "refresh") {
        setCorrection(emptyCorrection(recommendation));
      }
      setCorrectionState("error");
      setCorrectionError(correctionFailureMessage(error));
    }
  }

  return (
    <WorkflowComposerView
      workflows={WORKFLOWS}
      state={state}
      note={note}
      recommendation={recommendation}
      onStart={start}
      correction={{
        form: correction,
        state: correctionState,
        error: correctionError,
        onEdit: setCorrection,
        onSubmit: saveCorrection,
      }}
    />
  );
}
