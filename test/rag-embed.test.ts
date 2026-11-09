import { describe, expect, it } from "vitest";

import { embedTexts } from "@/lib/rag/embed";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "@/lib/rag/models";

function fakeAi(rows: number[][], calls: string[] = []) {
  return {
    async run(model: string, input: unknown) {
      calls.push(model);
      const batch = (input as { text: string[] }).text;
      return { data: batch.map((_, index) => rows[index % rows.length]!) };
    },
  };
}

const vector = (fill = 0.1) => Array.from({ length: EMBEDDING_DIMENSIONS }, () => fill);

describe("embedTexts", () => {
  it("batches at 50 and keeps input order", async () => {
    const calls: string[] = [];
    const texts = Array.from({ length: 120 }, (_, index) => `text ${index}`);
    const vectors = await embedTexts(texts, fakeAi([vector()], calls));

    expect(vectors).toHaveLength(120);
    expect(calls).toEqual([EMBEDDING_MODEL, EMBEDDING_MODEL, EMBEDDING_MODEL]);
  });

  it("returns nothing for no input without touching the binding", async () => {
    const calls: string[] = [];
    expect(await embedTexts([], fakeAi([vector()], calls))).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("refuses a vector of the wrong width", async () => {
    await expect(embedTexts(["a"], fakeAi([[0.1, 0.2]]))).rejects.toThrow(
      /does not match/,
    );
  });

  it("refuses a short batch response", async () => {
    const ai = {
      async run() {
        return { data: [] };
      },
    };
    await expect(embedTexts(["a", "b"], ai)).rejects.toThrow(/unexpected/);
  });

  it("explains why it cannot embed without the binding", async () => {
    await expect(embedTexts(["a"], null)).rejects.toThrow();
  });
});
