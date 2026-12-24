"use client";

import { useState } from "react";

export type ScanButtonState = "idle" | "sending" | "error";

/** Presentational half, so the states are testable without a DOM or a fetch. */
export function ScanButtonView({
  state,
  onStart,
}: {
  state: ScanButtonState;
  onStart: () => void;
}) {
  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        onClick={onStart}
        disabled={state === "sending"}
        aria-busy={state === "sending"}
        className="rounded-md bg-white px-4 py-2 text-sm font-medium text-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 disabled:opacity-60"
      >
        {state === "sending" ? "Starting…" : "Run scan"}
      </button>
      {state === "error" ? (
        <p role="alert" className="text-sm text-red-400">
          Could not start the scan. Please try again.
        </p>
      ) : null}
    </div>
  );
}

export function ScanButton({ workspaceId, onStarted }: { workspaceId: string; onStarted: () => void }) {
  const [state, setState] = useState<ScanButtonState>("idle");

  async function start() {
    setState("sending");
    try {
      const res = await fetch("/api/workspace/first-scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setState("idle");
      onStarted();
    } catch {
      setState("error");
    }
  }

  return <ScanButtonView state={state} onStart={start} />;
}
