import { afterAll, describe, expect, it } from "vitest";
import { describeWithDb } from "./helpers/db";
import { inArray, sql } from "drizzle-orm";

import { sha256Hex } from "@/lib/agent/crypto";
import { getDb } from "@/lib/db/client";
import { evidence, retrievalLogs, workspaces } from "@/lib/db/schema";
import { rrf, retrieve } from "@/lib/rag/retrieve";

const created: string[] = [];

async function workspace(name: string): Promise<string> {
  const [row] = await getDb()
    .insert(workspaces)
    .values({ name, slug: `${name}-${crypto.randomUUID().slice(0, 8)}` })
    .returning({ id: workspaces.id });
  created.push(row!.id);
  return row!.id;
}

function unit(index: number): number[] {
  const vector = new Array(768).fill(0);
  vector[index] = 1;
  return vector;
}

async function addEvidence(
  workspaceId: string,
  input: {
    title: string;
    body: string;
    chunks: Array<{ text: string; headingPath?: string; embedding?: number[] }>;
  },
): Promise<string> {
  const [row] = await getDb()
    .insert(evidence)
    .values({
      workspaceId,
      source: "test",
      externalId: crypto.randomUUID(),
      contentHash: crypto.randomUUID(),
      title: input.title,
      body: input.body,
    })
    .returning({ id: evidence.id });

  for (const [ordinal, chunk] of input.chunks.entries()) {
    const literal = chunk.embedding ? `[${chunk.embedding.join(",")}]` : null;
    await getDb().execute(sql`
      insert into evidence_chunks
        (workspace_id, evidence_id, ordinal, heading_path, text, tokens, embedding)
      values
        (${workspaceId}, ${row!.id}, ${ordinal}, ${chunk.headingPath ?? ""},
         ${chunk.text}, ${Math.ceil(chunk.text.length / 4)},
         ${literal}::vector)
    `);
  }
  return row!.id;
}

afterAll(async () => {
  if (created.length > 0) {
    await getDb().delete(workspaces).where(inArray(workspaces.id, created));
  }
});

describe("rrf", () => {
  it("fuses with k=60 and ranks by summed reciprocal rank", () => {
    expect(rrf([["a", "b"], ["b", "c"]])).toEqual([
      { id: "b", score: 1 / 61 + 1 / 62 },
      { id: "a", score: 1 / 61 },
      { id: "c", score: 1 / 62 },
    ]);
  });

  it("counts a document once per list and returns nothing for no lists", () => {
    const fused = rrf([["a", "a"], ["a"]]);
    expect(fused).toHaveLength(1);
    expect(fused[0]!.score).toBeCloseTo(1 / 61 + 1 / 61 + 1 / 61);
    expect(rrf([])).toEqual([]);
  });
});

describeWithDb("retrieve", () => {
  it("finds an exact identifier lexically when dense is unavailable", async () => {
    const ws = await workspace("lexical");
    const evidenceId = await addEvidence(ws, {
      title: "Security advisory",
      body: "The vulnerability CVE-2024-1234 allows remote code execution.",
      chunks: [
        {
          text: "The vulnerability CVE-2024-1234 allows remote code execution.",
          headingPath: "Advisory",
        },
      ],
    });

    const result = await retrieve(
      { workspaceId: ws, query: "CVE-2024-1234" },
      {
        embed: async () => {
          throw new Error("no AI binding");
        },
        rerank: async () => null,
      },
    );

    expect(result.dense).toBe("skipped");
    expect(result.refused).toBe(false);
    expect(result.passages[0]?.text).toContain("CVE-2024-1234");
    expect(result.passages[0]?.evidenceId).toBe(evidenceId);
    expect(result.passages[0]?.citation).toBe("Security advisory › Advisory");
  });

  it("finds a paraphrase through the dense arm alone", async () => {
    const ws = await workspace("dense");
    const vector = unit(3);
    await addEvidence(ws, {
      title: "Pricing",
      body: "Enterprise plans are billed annually per seat.",
      chunks: [
        {
          text: "Enterprise plans are billed annually per seat.",
          embedding: vector,
        },
      ],
    });

    const result = await retrieve(
      { workspaceId: ws, query: "how much does enterprise cost" },
      {
        embed: async () => [vector],
        rerank: async () => null,
      },
    );

    expect(result.dense).toBe("ok");
    expect(result.refused).toBe(false);
    expect(result.passages[0]?.text).toContain("Enterprise plans");
  });

  it("never returns another workspace's evidence", async () => {
    const mine = await workspace("mine");
    const theirs = await workspace("theirs");
    await addEvidence(theirs, {
      title: "Secret",
      body: "CVE-2024-9999 is their vulnerability.",
      chunks: [{ text: "CVE-2024-9999 is their vulnerability." }],
    });

    const result = await retrieve(
      { workspaceId: mine, query: "CVE-2024-9999" },
      {
        embed: async () => [unit(1)],
        rerank: async () => null,
      },
    );

    expect(result.passages).toEqual([]);
    expect(result.refused).toBe(true);
    expect(result.reason).toBe("no_evidence");
  });

  it("refuses an empty workspace honestly", async () => {
    const ws = await workspace("empty");
    const result = await retrieve(
      { workspaceId: ws, query: "pricing" },
      { embed: async () => [unit(1)], rerank: async () => null },
    );
    expect(result.refused).toBe(true);
    expect(result.reason).toBe("no_evidence");
  });

  it("refuses a low-confidence rerank and keeps a confident one", async () => {
    const ws = await workspace("rerank");
    await addEvidence(ws, {
      title: "Pricing",
      body: "Pricing starts at ten dollars.",
      chunks: [{ text: "Pricing starts at ten dollars." }],
    });

    const low = await retrieve(
      { workspaceId: ws, query: "pricing" },
      { embed: async () => [unit(1)], rerank: async () => [0.1] },
    );
    expect(low.rerank).toBe("ok");
    expect(low.refused).toBe(true);
    expect(low.reason).toBe("low_confidence");

    const high = await retrieve(
      { workspaceId: ws, query: "pricing" },
      { embed: async () => [unit(1)], rerank: async () => [0.92] },
    );
    expect(high.refused).toBe(false);
    expect(high.passages[0]?.score).toBeCloseTo(0.92);
  });

  it("drops individual passages below the threshold once reranking ran", async () => {
    const ws = await workspace("threshold");
    await addEvidence(ws, {
      title: "Pricing",
      body: "Pricing starts at ten dollars. Refunds are prorated to the day.",
      chunks: [
        { text: "Pricing starts at ten dollars." },
        { text: "Refunds are prorated to the day." },
      ],
    });

    const result = await retrieve(
      { workspaceId: ws, query: "pricing" },
      { embed: async () => [unit(1)], rerank: async () => [0.9, 0.2] },
    );

    // A confident top score must not drag a weak passage along with it.
    expect(result.refused).toBe(false);
    expect(result.passages).toHaveLength(1);
    expect(result.passages[0]?.text).toBe("Pricing starts at ten dollars.");
  });

  it("scores a passage with its title and heading, not only its body", async () => {
    const ws = await workspace("heading");
    await addEvidence(ws, {
      title: "Security and vulnerability disclosure",
      body: "Security\n\n## Reporting a vulnerability\nEmail security@vantage.test.",
      chunks: [
        {
          text: "Email security@vantage.test.",
          headingPath: "Security › Reporting a vulnerability",
        },
      ],
    });

    let seen: string[] = [];
    await retrieve(
      { workspaceId: ws, query: "report a vulnerability" },
      {
        embed: async () => [unit(1)],
        rerank: async (_query, contexts) => {
          seen = contexts;
          return [0.9];
        },
      },
    );

    // Relevance often lives in the heading ("Reporting a vulnerability"); a
    // reranker that only reads the body would miss this passage entirely.
    expect(seen[0]).toContain("Security and vulnerability disclosure");
    expect(seen[0]).toContain("Reporting a vulnerability");
    expect(seen[0]).toContain("Email security@vantage.test.");
  });

  it("logs a hash of the query, never the query", async () => {
    const ws = await workspace("logged");
    const query = "CVE-2024-1234 and pricing";
    await retrieve(
      { workspaceId: ws, query },
      { embed: async () => [unit(1)], rerank: async () => null },
    );

    const rows = await getDb()
      .select()
      .from(retrievalLogs)
      .where(inArray(retrievalLogs.workspaceId, [ws]));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.queryHash).toBe(await sha256Hex(query));
    expect(rows[0]!.queryHash).not.toContain("CVE");
  });

  it("rejects an empty query without touching the database", async () => {
    const result = await retrieve(
      { workspaceId: crypto.randomUUID(), query: "   " },
      { embed: async () => [unit(1)], rerank: async () => null },
    );
    expect(result).toMatchObject({ refused: true, reason: "empty_query" });
  });
});
