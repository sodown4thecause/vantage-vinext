import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cosineSimilarity,
  createNeonGatewayEmbedder,
  embedExemplarIfConfigured,
  EXEMPLAR_EMBEDDING_DIMENSIONS,
} from "@/lib/exemplars/embedding";
import { selectHybridContrastExemplars } from "@/lib/exemplars/hybrid";
import { selectCompactContrastExemplars } from "@/lib/exemplars/retrieval";
import {
  getMemoryExemplarEmbeddings,
  resetExemplarMemoryStore,
  setMemoryExemplarEmbedding,
  splitForThread,
} from "@/lib/exemplars/store";
import type { ExemplarView } from "@/lib/exemplars/types";

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const TARGET = {
  community: "r/SaaS",
  title: "auth tokens expiring after migration",
  text: "tokens invalid",
  tags: ["auth"],
};

function view(overrides: Partial<ExemplarView> = {}): ExemplarView {
  const id = overrides.id ?? crypto.randomUUID();
  const community = overrides.source?.community ?? "r/SaaS";
  const threadId = overrides.source?.threadId ?? `t-${id}`;
  return {
    id,
    source: {
      community,
      threadId,
      permalink: `https://example.test/${threadId}`,
      postedAt: "2026-05-14T09:30:00.000Z",
    },
    excerpt: "generic advice",
    judgment: "preferred",
    why: "because",
    tags: [],
    consent: { consentToStore: true, useForLearning: true },
    policyVersion: "reply-policy@3",
    weakerExcerpt: null,
    approvedDraftDiff: null,
    status: "saved",
    split: "train",
    createdAt: "2026-05-14T09:30:00.000Z",
    ...overrides,
  };
}

function vector(direction: number, dimensions = 8): number[] {
  const out = new Array<number>(dimensions).fill(0);
  out[direction] = 1;
  return out;
}

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  resetExemplarMemoryStore();
  delete process.env.NEON_AI_GATEWAY_BASE_URL;
  delete process.env.NEON_AI_GATEWAY_TOKEN;
});

afterEach(() => {
  delete process.env.VANTAGE_BACKEND;
  vi.unstubAllGlobals();
});

describe("hybrid exemplar retrieval (#200)", () => {
  it("scores paraphrases with embeddings over lexical-only matches and keeps the Jaccard fallback", () => {
    const paraphrase = view({
      id: "paraphrase",
      excerpt: "session rotation during provider cutover",
      why: "explain the rollback window",
      tags: [],
    });
    const lexical = view({
      id: "lexical",
      excerpt: "auth tokens expiring after migration",
      why: "tokens invalid auth",
      tags: ["auth"],
    });
    const embeddings = new Map([
      ["paraphrase", [0.99, 0.1, 0, 0, 0, 0, 0, 0]],
      ["lexical", vector(1)],
    ]);
    const targetEmbedding = vector(0);
    const hybrid = selectCompactContrastExemplars(TARGET, [lexical, paraphrase], {
      embeddings,
      targetEmbedding,
    });
    expect(hybrid.map((item) => item.id)).toEqual(["paraphrase", "lexical"]);
    // No embeddings -> the Jaccard path still ranks the lexical match first.
    const fallback = selectCompactContrastExemplars(TARGET, [paraphrase, lexical]);
    expect(fallback[0]!.id).toBe("lexical");
  });

  it("keeps k <= 2, train-only and stage separation under hybrid scoring", () => {
    const make = (id: string, overrides: Partial<ExemplarView> = {}) =>
      view({ id, excerpt: id, why: id, ...overrides });
    const pool = [
      make("one"),
      make("two"),
      make("three"),
      make("holdout", { split: "holdout" }),
      make("gate", { targetStage: "gate" }),
    ];
    const embeddings = new Map(pool.map((item) => [item.id, vector(0)]));
    const targetEmbedding = vector(0);
    const selected = selectCompactContrastExemplars(TARGET, pool, {
      embeddings,
      targetEmbedding,
      k: 9 as never,
    });
    expect(selected).toHaveLength(2);
    expect(selected.map((item) => item.id)).not.toContain("holdout");
    expect(selected.map((item) => item.id)).not.toContain("gate");
    expect(
      selectCompactContrastExemplars(TARGET, pool, {
        embeddings,
        targetEmbedding,
        stage: "gate",
      }).map((item) => item.id),
    ).toEqual(["gate"]);
  });

  it("uses memory embeddings through the async hybrid entry point and falls back without an embedder", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const trainIds: string[] = [];
    for (let i = 0; trainIds.length < 2 && i < 100; i += 1) {
      const id = `train-${i}`;
      if (splitForThread("r/SaaS", id) === "train") trainIds.push(id);
    }
    const paraphrase = await memoryExemplarStore.save(WORKSPACE, {
      source: {
        community: "r/SaaS",
        threadId: trainIds[0]!,
        permalink: "https://example.test/para",
        postedAt: "2026-05-14T09:30:00.000Z",
      },
      excerpt: "session rotation during provider cutover",
      judgment: "preferred",
      why: "explain the rollback window",
      tags: [],
      consent: { consentToStore: true, useForLearning: true },
      policyVersion: "reply-policy@3",
    });
    const lexical = await memoryExemplarStore.save(WORKSPACE, {
      source: {
        community: "r/SaaS",
        threadId: trainIds[1]!,
        permalink: "https://example.test/lex",
        postedAt: "2026-05-14T09:30:00.000Z",
      },
      excerpt: "auth tokens expiring after migration",
      judgment: "preferred",
      why: "tokens invalid auth",
      tags: ["auth"],
      consent: { consentToStore: true, useForLearning: true },
      policyVersion: "reply-policy@3",
    });
    const wide = (weights: [number, number]) => {
      const out = new Array<number>(EXEMPLAR_EMBEDDING_DIMENSIONS).fill(0);
      out[0] = weights[0];
      out[1] = weights[1];
      return out;
    };
    setMemoryExemplarEmbedding(WORKSPACE, paraphrase.id, wide([0.99, 0.1]));
    setMemoryExemplarEmbedding(WORKSPACE, lexical.id, wide([0, 1]));
    expect(getMemoryExemplarEmbeddings(WORKSPACE).size).toBe(2);
    const embedder = async () => wide([1, 0]);
    const hybrid = await selectHybridContrastExemplars(WORKSPACE, TARGET, { embedder });
    expect(hybrid[0]!.id).toBe(paraphrase.id);
    const fallback = await selectHybridContrastExemplars(WORKSPACE, TARGET, { embedder: null });
    expect(fallback[0]!.id).toBe(lexical.id);
  });

  it("embeds with the Neon gateway model and validates shape", async () => {
    expect(createNeonGatewayEmbedder({})).toBeNull();
    const vector1024 = new Array<number>(EXEMPLAR_EMBEDDING_DIMENSIONS).fill(0.1);
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ embedding: vector1024 }] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const embedder = createNeonGatewayEmbedder({
      NEON_AI_GATEWAY_BASE_URL: "https://gateway.test",
      NEON_AI_GATEWAY_TOKEN: "token",
    });
    expect(embedder).not.toBeNull();
    expect(await embedder!("excerpt\nwhy")).toHaveLength(1024);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://gateway.test/v1/embeddings",
      expect.objectContaining({ method: "POST" }),
    );
    const bad = createNeonGatewayEmbedder({
      NEON_AI_GATEWAY_BASE_URL: "https://gateway.test",
      NEON_AI_GATEWAY_TOKEN: "token",
    });
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ embedding: [1, 2] }] }), { status: 200 }),
    ));
    expect(await embedExemplarIfConfigured("text", bad)).toBeNull();
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 0], [1])).toBeNull();
  });

  it("ships the pinned exemplar embedding migration", () => {
    const sql = readFileSync("drizzle/pending/0017_exemplar_embeddings.sql", "utf8");
    // Postgres needs an index expression that is not one function call in its own parentheses.
    expect(sql).toMatch(/USING gin \(\(to_tsvector[\s\S]*\)\);\s*$/);
    expect(sql).toContain("PINNED UNAPPLIED");
    expect(sql).toContain('ADD COLUMN "embedding" halfvec(1024)');
    expect(sql).toContain('USING hnsw ("embedding" halfvec_cosine_ops)');
  });
});
