"use client";

import { useCallback, useEffect, useState } from "react";

import type { FirstScanRunView } from "@/lib/scan/types";
import { ScanButton } from "./scan-button";

/** Labels for the gate's closed set of skip reasons. */
export const SKIP_LABELS = {
  "already-answered": "Already answered",
  "no-concrete-opening": "No real opening",
  "nothing-new-from-this-founder": "Nothing new to add",
  "insufficient-evidence": "Not enough to go on",
} as const;

const CHOICE_LABELS: Record<string, string> = { use: "Using", not_for_me: "Good, not for me", edit: "Own reply saved", skip: "Skipped" };

export type QueueThread = {
  threadId: string;
  runId: string;
  rank: number;
  url: string;
  title: string;
  source: string;
  excerpt: string;
  postedAt: string;
  action: string | null;
  skipReason: string | null;
  replyText: string | null;
  /** Active learning #197: uncertain gate pick, shown first. */
  helpGate?: boolean;
};

export type Choice =
  | { action: "use" }
  | { action: "not_for_me" }
  | { action: "edit"; replyText: string }
  | { action: "skip"; skipReason: string };

const button =
  "rounded-md border border-white/15 px-3 py-1 text-xs font-medium text-neutral-200 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 aria-pressed:bg-white aria-pressed:text-neutral-900";

export function ThreadCard({ thread, onChoose, saving = false }: {
  thread: QueueThread;
  onChoose: (choice: Choice) => void;
  saving?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(thread.replyText ?? "");
  return (
    <li className="rounded-lg border border-white/10 bg-[#0c0d10] p-3">
      <a
        href={thread.url.startsWith("https://") ? thread.url : undefined}
        target="_blank"
        rel="noreferrer noopener"
        className="text-sm font-medium text-white underline-offset-2 hover:underline"
      >
        {thread.title}
      </a>
      <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-neutral-500">
        <span>
          {thread.source} · posted {thread.postedAt.slice(0, 10)}
          {thread.action ? ` · ${CHOICE_LABELS[thread.action] ?? thread.action}` : ""}
        </span>
        {thread.helpGate ? (
          <span
            className="rounded-full border border-orange-400/40 px-2 py-0.5 text-[10px] font-medium text-orange-300"
            title="The gate is unsure about this thread; your choice teaches it the most."
          >
            Help the gate
          </span>
        ) : null}
      </p>
      <p className="mt-2 line-clamp-3 text-sm text-neutral-300">{thread.excerpt}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={button} aria-pressed={thread.action === "use"} disabled={saving} onClick={() => {
          setEditing(false);
          onChoose({ action: "use" });
        }}>
          Use
        </button>
        <button type="button" className={button} aria-pressed={thread.action === "not_for_me"} disabled={saving} onClick={() => {
          setEditing(false);
          onChoose({ action: "not_for_me" });
        }}>
          Good, not for me
        </button>
        <button type="button" className={button} aria-pressed={thread.action === "edit"} aria-expanded={editing} disabled={saving} onClick={() => {
          // Start from what is saved, not from text typed before the last choice.
          if (!editing) setDraft(thread.replyText ?? "");
          setEditing(!editing);
        }}>
          Edit
        </button>
        <select
          aria-label="Skip with a reason"
          disabled={saving}
          className="rounded-md border border-white/15 bg-[#0c0d10] px-2 py-1 text-xs text-neutral-200"
          value={thread.action === "skip" ? thread.skipReason ?? "" : ""}
          onChange={(event) => {
            if (!event.target.value) return;
            setEditing(false);
            onChoose({ action: "skip", skipReason: event.target.value });
          }}
        >
          <option value="">Skip…</option>
          {Object.entries(SKIP_LABELS).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </div>
      {editing ? (
        <div className="mt-2 flex flex-col items-start gap-2">
          <textarea
            aria-label="Your reply"
            className="min-h-24 w-full rounded-md border border-white/15 bg-transparent p-2 text-sm text-neutral-100"
            maxLength={10_000}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button
            type="button"
            className={button}
            disabled={saving || !draft.trim()}
            onClick={() => {
              onChoose({ action: "edit", replyText: draft });
              setEditing(false);
            }}
          >
            Save reply
          </button>
        </div>
      ) : null}
    </li>
  );
}

const active = (run: FirstScanRunView | null) => run?.status === "queued" || run?.status === "running";

export function ThreadQueue({ workspaceId }: { workspaceId: string }) {
  const [threads, setThreads] = useState<QueueThread[]>([]);
  const [helpGate, setHelpGate] = useState<{ flagged: number; decided: number }>({ flagged: 0, decided: 0 });
  const [run, setRun] = useState<FirstScanRunView | null>(null);
  const [error, setError] = useState("");
  const [polls, setPolls] = useState(0);
  // One save per thread at a time, so an earlier request cannot overwrite a later choice.
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    const query = `?workspaceId=${encodeURIComponent(workspaceId)}`;
    try {
      const [list, status] = await Promise.all([
        fetch(`/api/workspace/threads${query}`),
        fetch(`/api/workspace/first-scan${query}`),
      ]);
      if (!list.ok || !status.ok) throw new Error("load failed");
      const body = (await list.json()) as {
        threads: QueueThread[];
        helpGate?: { flagged: number; decided: number };
      };
      setThreads(body.threads);
      setHelpGate(body.helpGate ?? { flagged: 0, decided: 0 });
      setRun(((await status.json()) as { run: FirstScanRunView | null }).run);
      setError("");
    } catch {
      setError("Could not load your threads.");
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load, polls]);

  // Keep checking while a scan is in flight.
  useEffect(() => {
    if (!active(run)) return;
    const timer = setTimeout(() => setPolls((count) => count + 1), 4_000);
    return () => clearTimeout(timer);
  }, [run, polls]);

  async function choose(thread: QueueThread, choice: Choice) {
    setSaving(thread.threadId);
    try {
      const res = await fetch("/api/workspace/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId, threadId: thread.threadId, runId: thread.runId, ...choice }),
      });
      if (!res.ok) throw new Error(String(res.status));
      await load();
    } catch {
      setError("Could not save your choice. Please try again.");
    } finally {
      setSaving(null);
    }
  }

  return (
    <section aria-labelledby="threads-heading" className="mb-6 flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="threads-heading" className="text-sm font-semibold text-white">Threads to reply to</h2>
          {run ? (
            <p role="status" className="text-xs text-neutral-500">
              {active(run) ? "Scanning…" : `Last scan ${run.status}: read ${run.read}, picked ${run.picked}.`}
            </p>
          ) : null}
          {helpGate.flagged > 0 ? (
            <p className="text-xs text-orange-300/80">
              Help the gate: {helpGate.flagged} flagged · {helpGate.decided} decided
            </p>
          ) : null}
        </div>
        <ScanButton workspaceId={workspaceId} onStarted={() => setPolls((count) => count + 1)} />
      </div>
      {error ? <p role="alert" className="text-sm text-red-400">{error}</p> : null}
      {threads.length ? (
        <ul className="flex flex-col gap-2">
          {threads.map((thread) => (
            <ThreadCard key={thread.threadId} thread={thread} saving={saving !== null} onChoose={(choice) => void choose(thread, choice)} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-neutral-500">No saved threads yet.</p>
      )}
    </section>
  );
}
