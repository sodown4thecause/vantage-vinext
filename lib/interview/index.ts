import { memoryBackend } from "@/lib/workspace/access";
import { memoryInterviewStore } from "./memory-store";
import type { InterviewStore } from "./types";

/**
 * Neon-backed interview store is not yet ported; memory mode is the default for
 * tests and local dev. In production without memory backend this throws so the
 * route returns 500 rather than silently losing state.
 * shortcut: no Neon interview persistence yet — port when profile/onboarding lands.
 */
const unavailableStore: InterviewStore = {
  async turn() {
    throw new Error("Interview backend is not configured");
  },
};

export function getInterviewStore(): InterviewStore {
  if (memoryBackend()) return memoryInterviewStore;
  // Allow test DB runs to use memory store when explicitly requested via backend,
  // but do not silently use memory in a real deployment.
  if (process.env.VANTAGE_INTERVIEW_BACKEND === "memory") return memoryInterviewStore;
  return unavailableStore;
}

export type { InterviewStore, InterviewTurnInput, InterviewTurnResult } from "./types";
