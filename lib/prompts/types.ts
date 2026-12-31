import type { QuestionId } from "@/lib/questions/types";

/** One chip above the composer. `prompt` is sent exactly as shown to the model. */
export type SuggestedPrompt = {
  id: string;
  label: string;
  prompt: string;
  question?: QuestionId;
  /** Why this one, in plain words; shown on hover. */
  why: string;
};
