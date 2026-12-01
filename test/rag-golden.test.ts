import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeWithDb } from "./helpers/db";
import { inArray, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { evidence, workspaces } from "@/lib/db/schema";
import { chunkDocument } from "@/lib/rag/chunk";
import { retrieve } from "@/lib/rag/retrieve";

type Fixture = {
  docs: Array<{ id: string; title: string; body: string }>;
  queries: Array<{ query: string; expect: string[] }>;
};

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/rag/golden.json", import.meta.url), "utf8"),
) as Fixture;

/**
 * Deterministic stand-in for Workers AI: a hashed bag of words. It is not a good
 * embedding, but it is stable across the seed and the query, which is all the
 * dense stage needs to be exercised under Node.
 */
const DIMENSIONS = 768;

function bucket(token: string): number {
  let hash = 2166136261;
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % DIMENSIONS;
}

function tokens(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function embed(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const token of tokens(text)) vector[bucket(token)]! += 1;
  const norm = Math.hypot(...vector) || 1;
  return vector.map((value) => value / norm);
}

const queryTokens = (query: string) => new Set(tokens(query));

const stem = (token: string) => token.slice(0, 6);

/** Overlap reranker, kept above the refusal threshold so recall is measured. */
async function overlapRerank(query: string, contexts: string[]): Promise<number[]> {
  const wanted = new Set(tokens(query).map(stem));
  return contexts.map((context) => {
    const present = new Set(tokens(context).map(stem));
    let hits = 0;
    for (const token of wanted) if (present.has(token)) hits += 1;
    return 0.6 + 0.4 * (hits / Math.max(1, wanted.size));
  });
}

const created: string[] = [];

async function seedWorkspace(): Promise<{ workspaceId: string; ids: Map<string, string> }> {
  const [row] = await getDb()
    .insert(workspaces)
    .values({
      name: "golden",
      slug: `golden-${crypto.randomUUID().slice(0, 8)}`,
    })
    .returning({ id: workspaces.id });
  const workspaceId = row!.id;
  created.push(workspaceId);

  const ids = new Map<string, string>();
  for (const doc of fixture.docs) {
    const [inserted] = await getDb()
      .insert(evidence)
      .values({
        workspaceId,
        source: "golden",
        externalId: doc.id,
        contentHash: crypto.randomUUID(),
        title: doc.title,
        body: doc.body,
      })
      .returning({ id: evidence.id });
    ids.set(doc.id, inserted!.id);

    for (const chunk of chunkDocument({ title: doc.title, body: doc.body })) {
      const literal = `[${embed(chunk.text).join(",")}]`;
      await getDb().execute(sql`
        insert into evidence_chunks
          (workspace_id, evidence_id, ordinal, heading_path, text, tokens, start_offset, end_offset, embedding)
        values
          (${workspaceId}, ${inserted!.id}, ${chunk.ordinal}, ${chunk.headingPath},
           ${chunk.text}, ${chunk.tokens}, ${chunk.startOffset}, ${chunk.endOffset}, ${literal}::vector)
      `);
    }
  }
  return { workspaceId, ids };
}

afterAll(async () => {
  if (created.length > 0) {
    await getDb().delete(workspaces).where(inArray(workspaces.id, created));
  }
});

const deps = {
  embed: async (texts: string[]) => texts.map(embed),
  rerank: overlapRerank,
};

// Seeding writes every chunk over the HTTP driver, so this suite runs long.
describeWithDb("retrieval golden set", { timeout: 120_000 }, () => {
  let seeded: { workspaceId: string; ids: Map<string, string> };

  beforeAll(async () => {
    seeded = await seedWorkspace();
  });

  it("surfaces the expected document for every authored query", async () => {
    const { workspaceId, ids } = seeded;
    const misses: string[] = [];

    for (const entry of fixture.queries) {
      const result = await retrieve(
        { workspaceId, query: entry.query, limit: 8 },
        deps,
      );
      const returned = new Set(result.passages.map((passage) => passage.evidenceId));
      for (const expected of entry.expect) {
        if (!returned.has(ids.get(expected)!)) {
          misses.push(`"${entry.query}" did not surface ${expected}`);
        }
      }
    }

    expect(misses, misses.join("\n")).toEqual([]);
  });

  it("cites what it returns and keeps every passage attributable", async () => {
    const { workspaceId, ids } = seeded;
    const result = await retrieve(
      { workspaceId, query: "CVE-2024-1234", limit: 8 },
      deps,
    );

    expect(result.refused).toBe(false);
    expect(result.dense).toBe("ok");
    expect(result.rerank).toBe("ok");
    expect(result.passages[0]?.evidenceId).toBe(ids.get("security"));
    for (const passage of result.passages) {
      expect(passage.citation.length).toBeGreaterThan(0);
      expect(passage.text.length).toBeGreaterThan(0);
    }
  });

  it("refuses an unseeded workspace instead of inventing passages", async () => {
    const [row] = await getDb()
      .insert(workspaces)
      .values({ name: "empty", slug: `empty-${crypto.randomUUID().slice(0, 8)}` })
      .returning({ id: workspaces.id });
    created.push(row!.id);

    const result = await retrieve({ workspaceId: row!.id, query: "pricing" }, deps);
    expect(result.refused).toBe(true);
    expect(result.reason).toBe("no_evidence");
    expect(result.passages).toEqual([]);
  });
});
