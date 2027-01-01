/** Shared contract between onboarding, the question reports and the suggested prompts. */
export const ONBOARDING_STEPS = ["website", "confirm", "goal", "places", "proof", "search_console", "capacity", "done"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const GOALS = ["first_users", "ai_citations", "search_traffic", "reply_faster"] as const;
export type Goal = (typeof GOALS)[number];

export const PLACES = ["reddit", "x", "hackernews", "linkedin", "github", "devto"] as const;
export type Place = (typeof PLACES)[number];

export type OnboardingAnswers = {
  /** The founder's own site, as normalised at the website step. */
  website?: string;
  /** What the founder confirmed. Kept so the chat can show and re-edit it; the profile is the source of truth. */
  confirmed?: ConfirmedProfile;
  goal?: Goal;
  places?: Place[];
  /** Original data, a named method or first-hand results the founder can stand behind. */
  proof?: string;
  /** Things a reply or article must never claim or mention. */
  offLimits?: string;
  minutesPerDay?: 10 | 20 | 40;
  /** Average value of one visit from search, in USD, for the exposure estimate. */
  valuePerVisitUsd?: number;
  searchConsole?: "connected" | "skipped";
};

export type ResearchStatus = "idle" | "running" | "ready" | "failed";

/** Everything here is a draft until the founder confirms it. */
export type ResearchDraft = {
  product: string;
  category: string;
  audience: string;
  positioning: string;
  competitors: { name: string; url: string; difference: string }[];
  topics: string[];
  communities: string[];
  sources: { url: string; title: string }[];
};

export type ConfirmedProfile = Omit<ResearchDraft, "sources">;

export type OnboardingState = {
  step: OnboardingStep;
  answers: OnboardingAnswers;
  researchStatus: ResearchStatus;
  research: ResearchDraft | null;
  completedAt: string | null;
};

/** Which data a workspace has, so prompts and reports never pretend. */
export type DataAvailability = {
  searchConsole: boolean;
  aiAnswerChecks: boolean;
  threads: boolean;
  decisions: boolean;
  proof: boolean;
  competitors: boolean;
};
