import { DATA_RULE, dataBlock } from "@/lib/experiments/evaluators";
import type { Resolved } from "./resolve";
import { hasLink, normalise, numbersSupported } from "./text";
import type { Claim, Stance } from "./types";

export const MAX_WORDS = 80;
const PER_SIDE = 2;
/** Four stances, two claims each, must fit the 3,000 characters the chat shows. */
const MAX_STATEMENT = 280;

export const LABEL: Record<Stance, string> = {
  do: "yes",
  avoid: "avoid it",
  no_effect: "no measurable effect",
  depends: "it depends",
};

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
const words = (text: string) => text.split(/\s+/).filter(Boolean);

const clipped = (text: string) => (text.length > MAX_STATEMENT ? `${text.slice(0, MAX_STATEMENT - 3).trimEnd()}...` : text);

/** Whole statements up to the word limit; the first is cut if it is too long alone. */
function joinStatements(claims: readonly Claim[]): string {
  let out = "";
  for (const statement of new Set(claims.map((claim) => sentence(claim.statement)))) {
    const next = out ? `${out} ${statement}` : statement;
    if (words(next).length > MAX_WORDS) return out || words(statement).slice(0, MAX_WORDS).join(" ");
    out = next;
  }
  return out;
}

/** Both sides and who found what, written by code so neither side can be lost. */
function disagreement(resolution: Resolved): string {
  const found = resolution.sides.flatMap((side) =>
    side.claims.slice(0, PER_SIDE).map((claim) => `${claim.domain} (${LABEL[side.stance]}): ${sentence(clipped(claim.statement))}`));
  return `Sources disagree. ${found.join(" ")}`;
}

/** The model words a settled position from the winning claims; code checks it. */
export async function writeGuidance(input: {
  question: string;
  resolution: Resolved;
  generate: (prompt: string) => Promise<string>;
}): Promise<string> {
  const { question, resolution, generate } = input;
  if (resolution.outcome === "contested") return disagreement(resolution);
  const claims = resolution.claims;
  const fallback = joinStatements(claims);
  const prompt = [
    `Write advice for a founder that answers: ${question}`,
    `The evidence says: ${LABEL[resolution.stance]}.`,
    `Use only the claims below. At most ${MAX_WORDS} words, plain English, no links, no new numbers. Reply with the advice only.`,
    DATA_RULE,
    ...claims.map((claim) => dataBlock(`${claim.statement}\nQuote: ${claim.quote}`)),
  ].join("\n");
  try {
    const text = normalise(await generate(prompt));
    const evidence = claims.map((claim) => `${claim.statement} ${claim.quote}`).join(" ");
    const usable = text && words(text).length <= MAX_WORDS && !hasLink(text) && numbersSupported(text, evidence);
    return usable ? text : fallback;
  } catch {
    return fallback;
  }
}
