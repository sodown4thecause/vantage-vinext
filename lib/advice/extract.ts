import { z } from "zod";

import { DATA_RULE, dataBlock } from "@/lib/experiments/evaluators";
import { hasLink, normalise, numbersIn, numbersSupported, pastDate, showsDate } from "./text";
import type { Stance, Topic } from "./types";

export { plainText } from "./text";

/** About 4,000 input tokens, well inside the per-call reservation. */
export const PAGE_CHARS = 16_000;
/** dataBlock keeps 2,000 characters, so a page is fenced in pieces of that size. */
const CHUNK = 2_000;

export type ExtractedClaim = {
  stance: Stance;
  statement: string;
  quote: string;
  sampleSize: number | null;
  publishedAt: string | null;
};
export type Extraction = { kind: "claim"; claim: ExtractedClaim } | { kind: "none" } | { kind: "dropped" };

const answerSchema = z.object({
  answers: z.literal(true),
  stance: z.enum(["do", "avoid", "no_effect", "depends"]),
  statement: z.string().trim().min(10).max(400),
  quote: z.string().max(2_000),
  sampleSize: z.number().int().positive().max(2_000_000_000).nullish().catch(null),
  publishedAt: z.string().nullish().catch(null),
});
const noAnswerSchema = z.object({ answers: z.literal(false) });

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
}

function prompt(topic: Topic, title: string, text: string): string {
  const chunks: string[] = [];
  for (let at = 0; at < text.length; at += CHUNK) chunks.push(dataBlock(text.slice(at, at + CHUNK)));
  return [
    "You read one web page and report how it answers one question.",
    `Question: ${topic.question}`,
    DATA_RULE,
    'Reply with JSON only: {"answers":true,"stance":"do|avoid|no_effect|depends","statement":"","quote":"","sampleSize":null,"publishedAt":null}',
    "stance: do = the answer is yes; avoid = the page says it harms or is not allowed; no_effect = the answer is no, no measurable effect; depends = only under a stated condition.",
    "statement: one sentence in your own words, at most 40 words, using only what the page says.",
    "quote: 20 to 300 characters copied exactly from the page that support the statement.",
    "sampleSize: the number of items the page's own data covers, else null. publishedAt: YYYY-MM-DD as shown on the page, else null.",
    'If the page does not answer the question, reply {"answers":false}.',
    "Page title:",
    dataBlock(title),
    "Page text:",
    ...chunks,
  ].join("\n");
}

/** One claim per page, kept only if the page really contains what it says. */
export async function extractClaim(input: {
  topic: Topic;
  page: { title: string; text: string; publishedAt: string | null };
  today: string;
  generate: (prompt: string) => Promise<string>;
}): Promise<Extraction> {
  const text = input.page.text.slice(0, PAGE_CHARS);
  const raw = parseJson(await input.generate(prompt(input.topic, input.page.title, text)));
  if (noAnswerSchema.safeParse(raw).success) return { kind: "none" };
  const answer = answerSchema.safeParse(raw).data;
  if (!answer) return { kind: "dropped" };

  const quote = normalise(answer.quote);
  if (quote.length < 20 || quote.length > 300 || !normalise(text).includes(quote)) return { kind: "dropped" };
  const evidence = `${input.page.title} ${text}`;
  if (hasLink(answer.statement) || !numbersSupported(answer.statement, evidence)) return { kind: "dropped" };

  const sampleSize = answer.sampleSize && numbersIn(text).includes(String(answer.sampleSize)) ? answer.sampleSize : null;
  const stated = pastDate(answer.publishedAt, input.today);
  const publishedAt = pastDate(input.page.publishedAt, input.today) ?? (stated && showsDate(text, stated) ? stated : null);
  return {
    kind: "claim",
    claim: { stance: answer.stance, statement: normalise(answer.statement), quote, sampleSize, publishedAt },
  };
}
