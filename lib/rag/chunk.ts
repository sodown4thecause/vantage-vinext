/**
 * Heading-aware chunking. Each chunk keeps the heading path it came from, so a
 * retrieved passage can cite "Pricing › Enterprise" instead of a bare page, and
 * the character offsets of its text within the source body, so a passage can
 * cite an exact quote/offset rather than a re-joined fragment.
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
  /** Character offset of the chunk's first character within the source `body`. */
  startOffset: number;
  /** Character offset one past the chunk's last character within `body`. */
  endOffset: number;
};

const MAX_TOKENS = 400;
const CHARS_PER_TOKEN = 4;
const MAX_CHARS = MAX_TOKENS * CHARS_PER_TOKEN;
/** 15% of the budget is carried forward so a sentence cut at a boundary survives. */
const OVERLAP_CHARS = Math.floor(MAX_CHARS * 0.15);

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** A substring of some text, with its inclusive/exclusive character offsets. */
type Span = { text: string; start: number; end: number };

type Section = { path: string[]; text: string; start: number; end: number };

/**
 * Splits on ATX headings, tracking the open heading stack and, for each section,
 * the absolute `[start, end)` character range it occupies in the body. The text
 * is sliced straight from `body` so CRLF and other original whitespace survive
 * intact, keeping section offsets exact for `body.slice(start, end)`.
 */
function splitSections(body: string): Section[] {
  const sections: Section[] = [];
  const stack: Array<{ level: number; title: string }> = [];
  let current: { path: string[]; start: number } = { path: [], start: 0 };
  let pos = 0;

  const flush = (end: number) => {
    if (end <= current.start) return;
    const text = body.slice(current.start, end);
    if (text.trim()) sections.push({ path: current.path, text, start: current.start, end });
  };

  while (pos <= body.length) {
    const newline = body.indexOf("\n", pos);
    const lineEnd = newline === -1 ? body.length : newline;
    const line = body.slice(pos, lineEnd);

    const heading = /^(#{1,6})\s+(.*\S)\s*$/.exec(line);
    if (heading) {
      flush(pos);
      const level = heading[1]!.length;
      while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
        stack.pop();
      }
      stack.push({ level, title: heading[2]! });
      current = {
        path: stack.map((entry) => entry.title),
        start: newline === -1 ? body.length : newline + 1,
      };
    }

    if (newline === -1) break;
    pos = newline + 1;
  }
  flush(body.length);
  return sections;
}

/** Sentence-ish split, keeping punctuation with the sentence and its offsets. */
function sentences(text: string): Span[] {
  const spans: Span[] = [];
  const n = text.length;
  let start = 0;
  for (let i = 0; i < n; i += 1) {
    const char = text[i]!;
    if (char === "." || char === "!" || char === "?") {
      const next = i + 1 < n ? text[i + 1]! : "";
      if (next === "" || /\s/.test(next)) {
        let j = i + 1;
        while (j < n && /\s/.test(text[j]!)) j += 1;
        const span = trimSpan(text, start, i + 1);
        if (span) spans.push(span);
        start = j;
        i = j - 1;
      }
    }
  }
  const tail = trimSpan(text, start, n);
  if (tail) spans.push(tail);
  return spans;
}

/** A span with surrounding whitespace trimmed away, or null when blank. */
function trimSpan(text: string, start: number, end: number): Span | null {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s]!)) s += 1;
  while (e > s && /\s/.test(text[e - 1]!)) e -= 1;
  if (s >= e) return null;
  return { text: text.slice(s, e), start: s, end: e };
}

/**
 * A single sentence larger than the budget is cut on words, or on characters
 * when it has no spaces at all (a URL, a hashed blob). Positions are preserved.
 */
function hardSplit(sentence: Span): Span[] {
  const parts: Span[] = [];
  const words: Span[] = [];
  const wordRe = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = wordRe.exec(sentence.text)) !== null) {
    words.push({
      text: match[0],
      start: sentence.start + match.index,
      end: sentence.start + match.index + match[0].length,
    });
  }

  let buffer: Span | null = null;
  const flush = () => {
    if (buffer) parts.push(buffer);
    buffer = null;
  };

  for (const word of words) {
    if (word.text.length > MAX_CHARS) {
      flush();
      let index = 0;
      while (index < word.text.length) {
        let end = index + MAX_CHARS;
        if (end < word.text.length) {
          // Never split a UTF-16 surrogate pair: if the cut lands on a high
          // surrogate, carry its low surrogate into this piece.
          const last = word.text.charCodeAt(end - 1);
          if (last >= 0xd800 && last <= 0xdbff) end += 1;
        } else {
          end = word.text.length;
        }
        const piece = word.text.slice(index, end);
        parts.push({
          text: piece,
          start: word.start + index,
          end: word.start + end,
        });
        index = end;
      }
      continue;
    }
    if (buffer && buffer.text.length + word.text.length + 1 > MAX_CHARS) flush();
    if (buffer) {
      buffer = { text: `${buffer.text} ${word.text}`, start: buffer.start, end: word.end };
    } else {
      buffer = { text: word.text, start: word.start, end: word.end };
    }
  }
  flush();
  return parts;
}

function packSplit(sectionText: string): Span[] {
  const units = sentences(sectionText).flatMap((sentence) =>
    sentence.text.length > MAX_CHARS ? hardSplit(sentence) : [sentence],
  );

  const chunks: Span[] = [];
  let current: Span[] = [];

  const emit = () => {
    if (current.length === 0) return;
    chunks.push({
      text: current.map((unit) => unit.text).join(" "),
      start: current[0]!.start,
      end: current[current.length - 1]!.end,
    });
  };

  for (const unit of units) {
    // Budget by the exact source-slice span (end - start), which includes the
    // original blank lines/CRLF that the trimmed units dropped. Counting only
    // trimmed text would let `body.slice(start, end)` exceed MAX_CHARS.
    if (current.length > 0 && unit.end - current[0]!.start > MAX_CHARS) {
      emit();
      const tail = current[current.length - 1]!;
      // Carry the last sentence into the next chunk for overlap, but only when
      // it still fits beside the incoming unit; a huge inter-sentence gap would
      // otherwise inflate the restored body slice past MAX_CHARS.
      current =
        tail.text.length <= OVERLAP_CHARS && unit.end - tail.start <= MAX_CHARS
          ? [tail]
          : [];
    }
    current.push(unit);
  }
  emit();
  return chunks.filter((chunk) => chunk.text.length > 0);
}

export function chunkDocument(input: { title?: string; body: string }): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of splitSections(input.body)) {
    const headingPath = section.path.join(" › ");
    for (const span of packSplit(section.text)) {
      const startOffset = section.start + span.start;
      const endOffset = section.start + span.end;
      // The chunk text is the exact body slice its offsets describe, so CRLF,
      // multi-line markdown and surrogate pairs survive untouched and
      // body.slice(startOffset, endOffset) === text always holds.
      const text = input.body.slice(startOffset, endOffset);
      chunks.push({
        ordinal: chunks.length,
        headingPath,
        text,
        tokens: estimateTokens(text),
        startOffset,
        endOffset,
      });
    }
  }
  return chunks;
}
