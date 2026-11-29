import { sql } from "drizzle-orm";

import { sha256Hex } from "@/lib/agent/crypto";
import { getDb } from "@/lib/db/client";
import { retrievalLogs } from "@/lib/db/schema";
import { getAi } from "@/lib/rag/ai";
import { embedTexts } from "@/lib/rag/embed";
import {
  FUSION_KEEP,
  REFUSAL_THRESHOLD,
  RESULT_LIMIT,
  RERANK_MODEL,
  RRF_K,
} from "@/lib/rag/models";

export type Passage = {
  /** Opaque, scoped identity; a citation, never an authorization token. */
  passageId: string;
  evidenceId: string;
  ordinal: number;
  headingPath: string;
  text: string;
  score: number;
  citation: string;
};

export type RetrievalResult = {
  passages: Passage[];
  refused: boolean;
  reason?: string;
  rerank: "ok" | "skipped";
  dense: "ok" | "skipped";
};

export type RetrievalDeps = {
  embed?: (texts: string[]) => Promise<number[][]>;
  /** Returns one relevance score per context, or null when it cannot run. */
  rerank?: (query: string, contexts: string[]) => Promise<number[] | null>;
};

type ChunkRow = {
  id: string;
  evidence_id: string;
  source: string;
  external_id: string;
  content_hash: string;
  ordinal: number;
  heading_path: string;
  text: string;
  title?: string;
  score?: number;
};

/**
 * Reciprocal Rank Fusion: score(d) = Σ 1 / (k + rank_i(d)), ranks starting at 1.
 * Order-insensitive across lists and scale-free, which is why the two retrievers
 * can disagree about units and still fuse sensibly.
 */
export function rrf(
  lists: string[][],
  k: number = RRF_K,
): Array<{ id: string; score: number }> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, index) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

const MAX_CANDIDATES = 50;

function rowsOf(result: unknown): ChunkRow[] {
  const value = result as { rows?: ChunkRow[] } | ChunkRow[];
  return Array.isArray(value) ? value : (value.rows ?? []);
}

async function lexicalCandidates(
  workspaceId: string,
  query: string,
): Promise<ChunkRow[]> {
  const rows = await getDb().execute(sql`
    select c.id, c.evidence_id, c.ordinal, c.heading_path, c.text, e.title, e.source, e.external_id, e.content_hash,
           ts_rank(e.search_vector, plainto_tsquery('english', ${query})) as score
    from evidence_chunks c
    join evidence e on e.id = c.evidence_id and e.workspace_id = c.workspace_id
    where c.workspace_id = ${workspaceId}
      and e.search_vector @@ plainto_tsquery('english', ${query})
    order by score desc, c.ordinal asc
    limit ${MAX_CANDIDATES}
  `);
  return rowsOf(rows);
}

async function denseCandidates(
  workspaceId: string,
  vector: number[],
): Promise<ChunkRow[]> {
  // Passed as a literal: the HTTP driver's array encoding is not a pgvector
  // literal, and a silently wrong cast would produce meaningless distances.
  const literal = `[${vector.join(",")}]`;
  const rows = await getDb().execute(sql`
    select c.id, c.evidence_id, c.ordinal, c.heading_path, c.text, e.title, e.source, e.external_id, e.content_hash,
           1 - (c.embedding <=> ${literal}::vector) as score
    from evidence_chunks c
    join evidence e on e.id = c.evidence_id and e.workspace_id = c.workspace_id
    where c.workspace_id = ${workspaceId}
      and c.embedding is not null
    order by c.embedding <=> ${literal}::vector
    limit ${MAX_CANDIDATES}
  `);
  return rowsOf(rows);
}

async function defaultRerank(
  query: string,
  contexts: string[],
): Promise<number[] | null> {
  const ai = await getAi();
  if (!ai) return null;
  const response = (await ai.run(RERANK_MODEL, {
    query,
    top_k: contexts.length,
    contexts: contexts.map((text) => ({ text })),
  })) as { response?: Array<{ id: number; score: number }> } | Array<{
    id: number;
    score: number;
  }>;

  const scored = Array.isArray(response) ? response : response?.response;
  if (!Array.isArray(scored)) return null;
  const out = new Array<number>(contexts.length).fill(0);
  for (const entry of scored) {
    if (typeof entry?.id === "number" && typeof entry?.score === "number") {
      out[entry.id] = entry.score;
    }
  }
  return out;
}

/**
 * Hybrid retrieval: lexical (tsvector) and dense (pgvector cosine) candidates
 * fused with RRF, then reranked. Refusal is a first-class outcome: a workspace
 * with no evidence gets `no_evidence`, and a weaker-than-threshold top rerank
 * score gets `low_confidence`, rather than letting the model answer from noise.
 *
 * Degradation is explicit in the result (`dense`/`rerank`) so a caller can tell
 * "nothing matched" from "half the pipeline was unavailable".
 */
export async function retrieve(
  input: { workspaceId: string; query: string; limit?: number },
  deps: RetrievalDeps = {},
): Promise<RetrievalResult> {
  const started = Date.now();
  const query = input.query.trim();
  if (!query) {
    return {
      passages: [],
      refused: true,
      reason: "empty_query",
      rerank: "skipped",
      dense: "skipped",
    };
  }

  const lexical = await lexicalCandidates(input.workspaceId, query);
  const byId = new Map<string, ChunkRow>();
  for (const row of lexical) byId.set(row.id, row);
  const lexicalIds = lexical.map((row) => row.id);

  let denseIds: string[] = [];
  let dense: "ok" | "skipped" = "skipped";
  try {
    const embed = deps.embed ?? ((texts: string[]) => embedTexts(texts));
    const [vector] = await embed([query]);
    if (vector && vector.length > 0) {
      const rows = await denseCandidates(input.workspaceId, vector);
      for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, row);
      denseIds = rows.map((row) => row.id);
      dense = "ok";
    }
  } catch {
    // No AI binding, or a bad embedding: lexical results still answer.
    dense = "skipped";
  }

  const fused = rrf([denseIds, lexicalIds]).slice(0, FUSION_KEEP);
  const candidates = fused
    .map((entry) => byId.get(entry.id))
    .filter((row): row is ChunkRow => Boolean(row));

  let reranked = candidates.map((row) => ({
    row,
    score: typeof row.score === "number" ? row.score : 0,
  }));
  let rerank: "ok" | "skipped" = "skipped";
  // The heading is often where the relevance lives ("Reporting a vulnerability"),
  // so the reranker reads the same citation a reader would see, not just the body.
  const rerankContext = (row: ChunkRow) =>
    [[row.title, row.heading_path].filter(Boolean).join(" › "), row.text]
      .filter(Boolean)
      .join("\n");
  try {
    const rerankFn = deps.rerank ?? defaultRerank;
    const scores = await rerankFn(query, candidates.map(rerankContext));
    if (scores && scores.length === candidates.length) {
      reranked = candidates.map((row, index) => ({
        row,
        score: scores[index] ?? 0,
      }));
      reranked.sort((a, b) => b.score - a.score);
      rerank = "ok";
    }
  } catch {
    rerank = "skipped";
  }

  // Once scores exist, a passage below the threshold is noise even when the top
  // one is confident: returning it would put unrelated text in front of the model.
  const kept =
    rerank === "ok"
      ? reranked.filter((entry) => entry.score >= REFUSAL_THRESHOLD)
      : reranked;

  const limit = input.limit ?? RESULT_LIMIT;
  // Use the schema's evidence identity plus exact chunk boundaries/content,
  // not generated row UUIDs or the query-dependent retrieval rank.
  const passages: Passage[] = await Promise.all(kept.slice(0, limit).map(async ({ row, score }) => ({
    passageId: `p1:${await sha256Hex(JSON.stringify([
      input.workspaceId, row.source, row.external_id, row.content_hash,
      row.ordinal, row.heading_path, row.text,
    ]))}`,
    evidenceId: row.evidence_id,
    ordinal: row.ordinal,
    headingPath: row.heading_path,
    text: row.text,
    score,
    citation: [row.title, row.heading_path].filter(Boolean).join(" › "),
  })));

  const refused = passages.length === 0;
  // No candidates at all is a different fact from "everything scored too low".
  const reason = refused
    ? candidates.length > 0 && rerank === "ok"
      ? "low_confidence"
      : "no_evidence"
    : undefined;
  const topScore = passages[0]?.score ?? 0;

  await getDb().insert(retrievalLogs).values({
      workspaceId: input.workspaceId,
      queryHash: await sha256Hex(query),
      candidates: { fused: fused.length, lexical: lexicalIds.length, dense: denseIds.length },
      scores: passages.map((passage) => Number(passage.score.toFixed(4))),
      topScore,
      refused,
      latencyMs: Date.now() - started,
    });

  return { passages: refused ? [] : passages, refused, reason, rerank, dense };
}
