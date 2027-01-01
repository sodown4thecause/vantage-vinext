/** Pure onboarding state machine. No I/O: the routes persist what this returns. */
import { z } from "zod";

import { isPublicHttpUrl } from "@/lib/http/public-fetch";
import { GOALS, ONBOARDING_STEPS, PLACES, type OnboardingState, type OnboardingStep } from "./types";

/** A founder types "acme.dev"; anything with its own scheme is judged as written. */
export function normalizeWebsite(value: string): string {
  const trimmed = value.trim();
  const full = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try { return new URL(full).toString(); } catch { return full; }
}

const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => text(max).min(1);
const website = required(300).transform(normalizeWebsite).refine(isPublicHttpUrl, "Use a public web address");
const competitorUrl = text(300).transform((value) => (value ? normalizeWebsite(value) : ""))
  .refine((value) => value === "" || isPublicHttpUrl(value), "Use a public web address");

export const answerSchema = z.discriminatedUnion("step", [
  // No website means "I do not have one".
  z.strictObject({ step: z.literal("website"), website: website.optional() }),
  // Leave the questions and go to the workspace. Everything can still be answered under Edit profile.
  z.strictObject({ step: z.literal("later") }),
  z.strictObject({
    step: z.literal("confirm"),
    product: required(600),
    category: text(100),
    audience: required(400),
    positioning: text(600),
    competitors: z.array(z.strictObject({ name: required(80), url: competitorUrl, difference: text(240) })).max(10),
    topics: z.array(required(60)).max(15),
    communities: z.array(required(60)).max(15),
  }),
  z.strictObject({ step: z.literal("goal"), goal: z.enum(GOALS) }),
  z.strictObject({ step: z.literal("places"), places: z.array(z.enum(PLACES)).min(1).max(PLACES.length) }),
  // For proof and capacity, sending nothing is how the founder skips.
  z.strictObject({ step: z.literal("proof"), proof: text(2_000).optional(), offLimits: text(1_000).optional() }),
  z.strictObject({ step: z.literal("search_console"), searchConsole: z.enum(["connected", "skipped"]) }),
  z.strictObject({
    step: z.literal("capacity"),
    minutesPerDay: z.union([z.literal(10), z.literal(20), z.literal(40)]).optional(),
    valuePerVisitUsd: z.number().positive().max(10_000).optional(),
  }),
]);
export type OnboardingAnswer = z.input<typeof answerSchema>;

export class OnboardingError extends Error {
  constructor(readonly code: "invalid" | "out_of_order" | "completed" | "not_connected") {
    super(`onboarding answer rejected: ${code}`);
    this.name = "OnboardingError";
  }
}

export const initialState = (): OnboardingState =>
  ({ step: "website", answers: {}, researchStatus: "idle", research: null, completedAt: null });

const indexOf = (step: OnboardingStep) => ONBOARDING_STEPS.indexOf(step);
/** Asked while research runs, so these two may be answered before confirm. */
const AHEAD: readonly OnboardingStep[] = ["goal", "places"];

export function applyAnswer(state: OnboardingState, input: unknown, now: Date = new Date()): OnboardingState {
  const parsed = answerSchema.safeParse(input);
  if (!parsed.success) throw new OnboardingError("invalid");
  const answer = parsed.data;
  // Search Console has its own page once onboarding is over.
  if (state.completedAt && (answer.step === "search_console" || answer.step === "later")) throw new OnboardingError("completed");
  if (answer.step === "later") return { ...state, step: "done", completedAt: now.toISOString() };
  const reachable = indexOf(answer.step) <= indexOf(state.step) || (state.step === "confirm" && AHEAD.includes(answer.step));
  if (!reachable) throw new OnboardingError("out_of_order");

  const next: OnboardingState = { ...state, answers: { ...state.answers } };
  const answers = next.answers;
  if (answer.step === "website") {
    if (!state.completedAt && state.step !== "website" && answers.website !== answer.website) {
      // A different site makes the draft and the confirmation stale.
      delete answers.confirmed;
      Object.assign(next, { step: "confirm", researchStatus: "idle", research: null });
    }
    answers.website = answer.website;
  } else if (answer.step === "confirm") {
    const { step: _, ...confirmed } = answer;
    answers.confirmed = confirmed;
  } else if (answer.step === "goal") answers.goal = answer.goal;
  else if (answer.step === "places") answers.places = [...new Set(answer.places)];
  else if (answer.step === "proof") {
    answers.proof = answer.proof || undefined;
    answers.offLimits = answer.offLimits || undefined;
  } else if (answer.step === "search_console") answers.searchConsole = answer.searchConsole;
  else {
    answers.minutesPerDay = answer.minutesPerDay;
    answers.valuePerVisitUsd = answer.valuePerVisitUsd;
  }

  if (answer.step === state.step) {
    let index = indexOf(state.step) + 1;
    while ((ONBOARDING_STEPS[index] === "goal" && answers.goal) || (ONBOARDING_STEPS[index] === "places" && answers.places)) index += 1;
    next.step = ONBOARDING_STEPS[index]!;
    if (next.step === "done") next.completedAt = now.toISOString();
  }
  return next;
}

export type Question = OnboardingStep | "waiting";

/** What to ask now. `holding` is the question already on screen, which is not pulled away mid-answer. */
export function currentQuestion(state: OnboardingState, holding?: Question): Question {
  if (state.completedAt || state.step === "done") return "done";
  if (state.step !== "confirm") return state.step;
  const { goal, places } = state.answers;
  if ((holding === "goal" && !goal) || (holding === "places" && !places)) return holding;
  if (state.researchStatus !== "running") return "confirm";
  return !goal ? "goal" : !places ? "places" : "waiting";
}
