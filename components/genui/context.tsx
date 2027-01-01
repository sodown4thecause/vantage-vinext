"use client";

import { createContext, useContext } from "react";

import { traceClaims, type Claim, type TraceIndex } from "@/lib/genui/trace";

export type GenUiState = {
  /** Numbers found in this message's tool results. */
  index: TraceIndex;
  streaming: boolean;
  workspaceId: string;
  busy?: boolean;
  onPrompt?: (prompt: string) => void;
};

const NOTES = {
  estimate: "Estimate from stated assumptions",
  quoted: "From a post or source, not measured by you",
  untraced: "Estimate, not from your data",
} as const;

export const GenUiContext = createContext<GenUiState>({ index: [], streaming: false, workspaceId: "" });

/** Says when a visual's figures are estimates or are not in the tool results. */
export function TraceBadge({ claims }: { claims: Claim[] }) {
  const { index, streaming } = useContext(GenUiContext);
  if (streaming || claims.length === 0) return null;
  const status = traceClaims(index, claims);
  if (status === "traced") return null;
  return (
    <span className="mt-2 inline-block rounded-full border border-amber-400/40 px-2 py-0.5 text-[11px] leading-4 text-amber-300">
      {NOTES[status]}
    </span>
  );
}
