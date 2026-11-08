"use client";

import { useState } from "react";

export function ScanButton({ workspaceId }: { workspaceId: string }) {
  const [state, setState] = useState<"idle" | "sending" | "error">("idle");

  async function start() {
    setState("sending");
    try {
      const res = await fetch("/api/workspace/first-scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      if (!res.ok) throw new Error(String(res.status));
      window.location.reload();
    } catch {
      setState("error");
    }
  }

  return (
    <button
      type="button"
      onClick={start}
      disabled={state === "sending"}
      className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
    >
      {state === "sending" ? "Starting…" : "Run first scan"}
    </button>
  );
}
