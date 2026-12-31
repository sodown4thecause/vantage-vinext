/** Server side: gather what suggestPrompts needs. A failing source never hides the chips. */
import { getMessageStore, type ChatLane } from "@/lib/chat/message-store";
import { extractUIMessageText, storedMessagesToUIMessages } from "@/lib/chat/messages";
import { getProfileStore } from "@/lib/chat/profile-store";
import { dataAvailability, getOnboarding } from "@/lib/onboarding/store";
import type { DataAvailability, OnboardingState } from "@/lib/onboarding/types";
import { suggestPrompts, type SuggestProfile } from "./suggest";
import type { SuggestedPrompt } from "./types";

export type LoadPromptsDeps = {
  profile?: (workspaceId: string) => Promise<SuggestProfile | null>;
  onboarding?: (workspaceId: string) => Promise<OnboardingState | null>;
  availability?: (workspaceId: string) => Promise<DataAvailability>;
  recentUserTexts?: (workspaceId: string) => Promise<string[]>;
  now?: () => Date;
};

const NO_DATA: DataAvailability = { searchConsole: false, aiAnswerChecks: false, threads: false, decisions: false, proof: false, competitors: false };

async function attempt<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch {
    return fallback;
  }
}

async function storedUserTexts(workspaceId: string): Promise<string[]> {
  const stored = await getMessageStore().list(workspaceId, 20);
  return storedMessagesToUIMessages(stored).filter((m) => m.role === "user").map(extractUIMessageText);
}

export async function loadSuggestedPrompts(workspaceId: string, lane: ChatLane, deps: LoadPromptsDeps = {}): Promise<SuggestedPrompt[]> {
  const [profile, onboarding, data, recentUserTexts] = await Promise.all([
    attempt<SuggestProfile | null>(() => (deps.profile ?? ((id) => getProfileStore().get(id)))(workspaceId), null),
    attempt(() => (deps.onboarding ?? getOnboarding)(workspaceId), null),
    attempt(() => (deps.availability ?? dataAvailability)(workspaceId), NO_DATA),
    attempt(() => (deps.recentUserTexts ?? storedUserTexts)(workspaceId), []),
  ]);
  // Research is a draft until confirmed, so its category is only used afterwards.
  const confirmed = onboarding && onboarding.step !== "website" && onboarding.step !== "confirm";
  return suggestPrompts({
    profile: { ...profile, category: confirmed ? onboarding.research?.category : null },
    answers: onboarding?.answers ?? {},
    data,
    lane,
    recentUserTexts,
    now: deps.now?.() ?? new Date(),
  });
}
