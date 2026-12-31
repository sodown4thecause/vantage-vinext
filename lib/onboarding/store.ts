/** PLACEHOLDER: the onboarding part replaces this module. */
import type { DataAvailability, OnboardingState } from "./types";

export async function getOnboarding(_workspaceId: string): Promise<OnboardingState | null> {
  return null;
}

export async function dataAvailability(_workspaceId: string): Promise<DataAvailability> {
  return { searchConsole: false, aiAnswerChecks: false, threads: false, decisions: false, proof: false, competitors: false };
}
