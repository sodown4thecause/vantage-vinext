import { describe, expect, it } from "vitest";

import { chunkDocument, estimateTokens } from "@/lib/rag/chunk";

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
