/**
 * Heading-aware chunking. Each chunk keeps the heading path it came from, so a
 * retrieved passage can cite "Pricing › Enterprise" instead of a bare page.
 *
 * Token counts are estimated at four characters per token rather than computed
 * with a tokenizer: the boundary only needs to be approximately right, and a
 * tokenizer dependency would be the only thing in this module.
 */

export type Chunk = {
  ordinal: number;
  /** Headings joined with " › ", e.g. "Pricing › Enterprise". Empty at the top. */
  headingPath: string;
  text: string;
  tokens: number;
};

const MAX_TOKENS = 400;
const CHARS_PER_TOKEN = 4;
const MAX_CHARS = MAX_TOKENS * CHARS_PER_TOKEN;
/** 15% of the budget is carried forward so a sentence cut at a boundary survives. */
const OVERLAP_CHARS = Math.floor(MAX_CHARS * 0.15);

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

type Section = { path: string[]; text: string };

/** Splits on ATX headings, tracking the open heading stack. */
function splitSections(body: string): Section[] {
  const sections: Section[] = [];
  const stack: Array<{ level: number; title: string }> = [];
  let current: Section = { path: [], text: "" };

  const flush = () => {
    if (current.text.trim()) sections.push(current);
  };

  for (const line of body.split(/\r?\n/)) {
    const heading = /^(#{1,6})\s+(.*\S)\s*$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1]!.length;
      while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
        stack.pop();
      }
      stack.push({ level, title: heading[2]! });
      current = { path: stack.map((entry) => entry.title), text: "" };
      continue;
    }
    current.text += `${line}\n`;
  }
  flush();
  return sections;
}

/** Sentence-ish split: keeps the punctuation with the sentence. */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** A single sentence larger than the budget is cut on words, or on characters
 * when it has no spaces at all (a URL, a hashed blob). */
function hardSplit(sentence: string): string[] {
  const parts: string[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) parts.push(buffer);
    buffer = "";
  };

  for (const word of sentence.split(/\s+/).filter(Boolean)) {
    if (word.length > MAX_CHARS) {
      flush();
      for (let index = 0; index < word.length; index += MAX_CHARS) {
        parts.push(word.slice(index, index + MAX_CHARS));
      }
      continue;
    }
    if (buffer && buffer.length + word.length + 1 > MAX_CHARS) flush();
    buffer = buffer ? `${buffer} ${word}` : word;
  }
  flush();
  return parts;
}

function packSplit(sectionText: string): string[] {
  const units = sentences(sectionText).flatMap((sentence) =>
    sentence.length > MAX_CHARS ? hardSplit(sentence) : [sentence],
  );

  const chunks: string[] = [];
  let current: string[] = [];
  let length = 0;

  const push = () => {
    if (current.length === 0) return;
    chunks.push(current.join(" "));
    // Carry the last sentence into the next chunk when it fits the overlap budget.
    const tail = current[current.length - 1]!;
    current = tail.length <= OVERLAP_CHARS ? [tail] : [];
    length = current.join(" ").length;
  };

  for (const unit of units) {
    const extra = unit.length + (current.length > 0 ? 1 : 0);
    if (length + extra > MAX_CHARS) push();
    current.push(unit);
    length += unit.length + (current.length > 1 ? 1 : 0);
  }
  if (current.length > 0) chunks.push(current.join(" "));
  return chunks.filter(Boolean);
}

export function chunkDocument(input: { title?: string; body: string }): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of splitSections(input.body)) {
    const headingPath = section.path.join(" › ");
    for (const text of packSplit(section.text)) {
      chunks.push({
        ordinal: chunks.length,
        headingPath,
        text,
        tokens: estimateTokens(text),
      });
    }
  }
  return chunks;
}
