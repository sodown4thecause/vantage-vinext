import { describe, expect, it } from "vitest";

import { chunkDocument, estimateTokens } from "@/lib/rag/chunk";

/** True when `text` contains a UTF-16 surrogate not paired with its other half. */
function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      const prev = text.charCodeAt(i - 1);
      if (!(prev >= 0xd800 && prev <= 0xdbff)) return true;
    }
  }
  return false;
}

describe("chunkDocument", () => {
  it("splits on headings and keeps the heading path", () => {
    const chunks = chunkDocument({ title: "T", body: "# A\nalpha\n## B\nbeta" });
    expect(chunks.map((chunk) => chunk.headingPath)).toEqual(["A", "A › B"]);
    expect(chunks.map((chunk) => chunk.text.trim())).toEqual(["alpha", "beta"]);
    expect(chunks.map((chunk) => chunk.ordinal)).toEqual([0, 1]);
  });

  it("records each chunk's character offsets within the body", () => {
    const chunks = chunkDocument({ title: "T", body: "# A\nalpha\n## B\nbeta" });
    expect(chunks[0]).toMatchObject({ headingPath: "A", text: "alpha", startOffset: 4, endOffset: 9 });
    expect(chunks[1]).toMatchObject({ headingPath: "A › B", text: "beta", startOffset: 15, endOffset: 19 });
  });

  it("keeps each chunk's text as an exact body slice, preserving CRLF and multi-line markdown", () => {
    const body = [
      "# Intro",
      "First sentence. Second sentence.",
      "",
      "## Details",
      "- item one",
      "- item two",
      "",
      "Wrap up here. Done.",
    ].join("\r\n");
    const chunks = chunkDocument({ title: "T", body });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(body.slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.text);
    }
  });

  it("never splits a UTF-16 surrogate pair when hard-splitting a long run", () => {
    const pair = "\u{1F600}"; // 😀 — two UTF-16 code units
    const body = "a".repeat(1599) + pair + "b".repeat(100);
    const chunks = chunkDocument({ title: "T", body });
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      expect(body.slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.text);
      expect(hasLoneSurrogate(chunk.text)).toBe(false);
    }
  });

  it("keeps text before the first heading at the top level", () => {
    const chunks = chunkDocument({
      title: "T",
      body: "intro paragraph\n# A\nalpha",
    });
    expect(chunks.map((chunk) => chunk.headingPath)).toEqual(["", "A"]);
  });

  it("chunks a document with no headings", () => {
    const chunks = chunkDocument({ title: "T", body: "word ".repeat(900) });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]!.headingPath).toBe("");
    for (const chunk of chunks) {
      expect(chunk.tokens).toBeLessThanOrEqual(480);
    }
  });

  it("hard-splits a single sentence larger than the budget", () => {
    const chunks = chunkDocument({ title: "T", body: "x".repeat(4_000) });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.text.length <= 1_700)).toBe(true);
  });

  it("keeps exact source slices within the budget despite inter-sentence whitespace", () => {
    // MAX_CHARS = MAX_TOKENS * CHARS_PER_TOKEN = 1600. Two short sentences
    // separated by a large run of original whitespace must not merge into one
    // chunk whose restored body slice (CRLF included) blows past the budget.
    const gap = "\r\n".repeat(1_000);
    const body = `First sentence.${gap}Second sentence.`;
    const chunks = chunkDocument({ title: "T", body });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(body.slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.text);
      expect(chunk.text.length).toBeLessThanOrEqual(1_600);
    }
  });

  it("carries a sentence tail into the next chunk for overlap", () => {
    const sentence = `${"a".repeat(700)}.`;
    const body = `${sentence} ${sentence} ${sentence}`;
    const chunks = chunkDocument({ title: "T", body });
    expect(chunks.length).toBeGreaterThan(1);
    const firstTail = chunks[0]!.text.slice(-20);
    expect(chunks[1]!.text.startsWith("a")).toBe(true);
    expect(chunks[1]!.text).toContain(firstTail.slice(0, 10));
  });

  it("returns nothing for a blank body", () => {
    expect(chunkDocument({ title: "T", body: "\n\n  \n" })).toEqual([]);
  });

  it("estimates tokens at four characters each", () => {
    expect(estimateTokens("12345678")).toBe(2);
    expect(estimateTokens("")).toBe(0);
  });
});
