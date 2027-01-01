/** Every word the onboarding chat says. Short, plain, no hype. */
import type { Question } from "./flow";
import { ONBOARDING_STEPS, type Goal, type OnboardingState, type OnboardingStep, type Place } from "./types";

export const QUESTIONS: Record<Question, { ask: string; hint?: string }> = {
  website: { ask: "Hi. What is your website?", hint: "I will read it and draft your profile, so you have less to type." },
  confirm: { ask: "Is this right?", hint: "Change anything that is off. Nothing is saved to your profile until you confirm." },
  goal: { ask: "What do you want most right now?" },
  places: { ask: "Where do your buyers talk?", hint: "Pick all that apply." },
  proof: { ask: "What can you prove first-hand, and what must we never claim?", hint: "Original data, a named method or results you have seen yourself." },
  search_console: { ask: "Connect Google Search Console?", hint: "Read-only. It shows what people search before they find you." },
  capacity: { ask: "How many minutes a day can you give this?", hint: "A rough value for one search visit helps size the opportunity." },
  waiting: { ask: "I am still reading your site.", hint: "I will show you a draft to check as soon as it is ready." },
  done: { ask: "That is everything. Your workspace is ready." },
};

export const GOAL_LABELS: Record<Goal, string> = {
  first_users: "First users",
  ai_citations: "AI citations",
  search_traffic: "Search traffic",
  reply_faster: "Faster replies",
};

export const PLACE_LABELS: Record<Place, string> = {
  reddit: "Reddit",
  x: "X",
  hackernews: "Hacker News",
  linkedin: "LinkedIn",
  github: "GitHub",
  devto: "DEV",
};

export const LABELS = {
  send: "Send",
  continue: "Continue",
  confirm: "Looks right",
  skip: "Skip",
  edit: "Edit",
  cancel: "Cancel",
  websitePlaceholder: "yourproduct.com",
  product: "Product",
  category: "Category",
  audience: "Buyer",
  positioning: "Positioning",
  competitors: "Competitors",
  competitorName: "Name",
  competitorUrl: "Website",
  competitorDifference: "How you differ",
  addCompetitor: "Add competitor",
  remove: "Remove",
  topics: "Topics (comma separated)",
  communities: "Communities (comma separated)",
  sources: "Pages I read",
  proof: "What you can prove",
  offLimits: "Never claim or mention",
  minutes: "minutes",
  valuePerVisit: "Value of one search visit in USD (optional)",
  connect: "Connect Search Console",
  chooseProperty: "Choose a property",
  useProperty: "Use this property",
  lookUp: "Look up my site",
  open: "Open your workspace",
  noWebsite: "I do not have one yet",
  later: "Do this later",
};

export const NOTES = {
  researching: "Reading your site and looking for competitors. This can take a minute.",
  researchFailed: "I could not research your site. Please fill this in yourself.",
  sendFailed: "That did not save. Please try again.",
  noProperties: "That Google account has no Search Console properties. You can skip this.",
  propertiesFailed: "I could not load your properties. Try again or skip.",
  connected: "Google Search Console is connected.",
  connectFailed: "Google Search Console did not connect. Try again or skip.",
  checkConfirm: "Add your product and buyer to continue.",
  badWebsite: "That does not look like a public web address. Please check it.",
  invalid: "Please check what you entered, including any web addresses.",
};

export const progress = (question: Question): string => {
  const total = ONBOARDING_STEPS.length - 1;
  const step: OnboardingStep = question === "waiting" ? "confirm" : question;
  return `${Math.min(ONBOARDING_STEPS.indexOf(step) + 1, total)} of ${total}`;
};

export type Turn = { step: OnboardingStep; ask: string; answer: string };

/** The answered questions, rebuilt from saved state so a reload shows the same conversation. */
export function transcript(state: OnboardingState): Turn[] {
  const { answers } = state;
  const passed = (step: OnboardingStep) => ONBOARDING_STEPS.indexOf(step) < ONBOARDING_STEPS.indexOf(state.step);
  const skipped = (step: OnboardingStep) => (passed(step) ? "Skipped" : undefined);
  const said: Partial<Record<OnboardingStep, string | undefined>> = {
    website: answers.website ?? skipped("website"),
    confirm: !answers.confirmed ? skipped("confirm") : `${answers.confirmed.product}\nBuyer: ${answers.confirmed.audience}`,
    goal: answers.goal ? GOAL_LABELS[answers.goal] : skipped("goal"),
    places: answers.places?.map((place) => PLACE_LABELS[place]).join(", ") ?? skipped("places"),
    proof: passed("proof")
      ? [answers.proof, answers.offLimits && `Never claim: ${answers.offLimits}`].filter(Boolean).join("\n") || "Skipped"
      : undefined,
    search_console: passed("search_console") ? (answers.searchConsole === "connected" ? "Connected" : "Skipped") : undefined,
    capacity: passed("capacity")
      ? [answers.minutesPerDay && `${answers.minutesPerDay} minutes a day`, answers.valuePerVisitUsd && `$${answers.valuePerVisitUsd} a visit`]
          .filter(Boolean).join(", ") || "Skipped"
      : undefined,
  };
  return ONBOARDING_STEPS.flatMap((step) => (said[step] ? [{ step, ask: QUESTIONS[step].ask, answer: said[step]! }] : []));
}
