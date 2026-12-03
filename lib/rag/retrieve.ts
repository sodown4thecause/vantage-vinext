import { sql } from "drizzle-orm";

import { sha256Hex } from "@/lib/agent/crypto";
import { getDb } from "@/lib/db/client";
import { retrievalLogs } from "@/lib/db/schema";
import { getAi } from "@/lib/rag/ai";
import { embedTexts } from "@/lib/rag/embed";
import {
  FUSION_KEEP,
  MAX_PASSAGE_CHARS,
  REFUSAL_THRESHOLD,
  RESULT_LIMIT,
  RERANK_MODEL,
  RRF_K,
} from "@/lib/rag/models";

export type Passage = {
  /** Opaque, scoped identity; a citation, never an authorization token. */
  passageId: string;
  /** The workspace this passage was retrieved within. */
  workspaceId: string;
  evidenceId: string;
  /** Evidence content hash; the version of this document snapshot. */
  contentHash: string;
  ordinal: number;
  headingPath: string;
  text: string;
  /** Character offsets of this passage within the evidence body, or null for
   * legacy rows predating the offset columns. */
  startOffset: number | null;
  endOffset: number | null;
  /** Canonical URL of the source evidence, when known. */
  url: string | null;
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
  url?: string | null;
  start_offset?: number | null;
  end_offset?: number | null;
  expires_at?: string | number | Date | null;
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

/** An evidence row is live when it has no expiry, or its expiry is in the future. */
function isExpired(expiresAt: unknown): boolean {
  if (expiresAt === null || expiresAt === undefined) return false;
  const time =
    expiresAt instanceof Date
      ? expiresAt.getTime()
      : typeof expiresAt === "number"
        ? expiresAt
        : Date.parse(String(expiresAt));
  if (Number.isNaN(time)) return false;
  return time <= Date.now();
}

/**
 * Postgres `undefined_column` (SQLSTATE 42703) surfaces as a message naming the
 * missing column. It is how a pre-0003 database tells us the offset/expiry
 * columns do not exist yet, so the rollout must not hard-fail on those DBs.
 */
function isMissingColumn(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /42703|does not exist/i.test(error.message);
}

async function lexicalCandidates(
  workspaceId: string,
  query: string,
): Promise<ChunkRow[]> {
  try {
    const rows = await getDb().execute(sql`
      select c.id, c.evidence_id, c.ordinal, c.heading_path, c.text, c.start_offset, c.end_offset,
             e.title, e.source, e.external_id, e.content_hash, e.url, e.expires_at,
             ts_rank(
               to_tsvector('english', c.text) || to_tsvector('english', coalesce(e.title, '') || ' ' || coalesce(c.heading_path, '')),
               plainto_tsquery('english', ${query})
             ) as score
      from evidence_chunks c
      join evidence e on e.id = c.evidence_id and e.workspace_id = c.workspace_id
      where c.workspace_id = ${workspaceId}
        and (
          to_tsvector('english', c.text) || to_tsvector('english', coalesce(e.title, '') || ' ' || coalesce(c.heading_path, ''))
        ) @@ plainto_tsquery('english', ${query})
        and (e.expires_at is null or e.expires_at > now())
      order by score desc, c.ordinal asc
      limit ${MAX_CANDIDATES}
    `);
    return rowsOf(rows);
  } catch (error) {
    if (!isMissingColumn(error)) throw error;
    // Pre-0003 schema: offsets and expiry do not exist yet. Return the same
    // lexical ranking without those columns, so rows carry null offsets and are
    // treated as live (the in-memory expiry filter is a no-op on undefined).
    const rows = await getDb().execute(sql`
      select c.id, c.evidence_id, c.ordinal, c.heading_path, c.text,
             e.title, e.source, e.external_id, e.content_hash, e.url,
             ts_rank(
               to_tsvector('english', c.text) || to_tsvector('english', coalesce(e.title, '') || ' ' || coalesce(c.heading_path, '')),
               plainto_tsquery('english', ${query})
             ) as score
      from evidence_chunks c
      join evidence e on e.id = c.evidence_id and e.workspace_id = c.workspace_id
      where c.workspace_id = ${workspaceId}
        and (
          to_tsvector('english', c.text) || to_tsvector('english', coalesce(e.title, '') || ' ' || coalesce(c.heading_path, ''))
        ) @@ plainto_tsquery('english', ${query})
      order by score desc, c.ordinal asc
      limit ${MAX_CANDIDATES}
    `);
    return rowsOf(rows);
  }
}

async function denseCandidates(
  workspaceId: string,
  vector: number[],
): Promise<ChunkRow[]> {
  // Passed as a literal: the HTTP driver's array encoding is not a pgvector
  // literal, and a silently wrong cast would produce meaningless distances.
  const literal = `[${vector.join(",")}]`;
  try {
    const rows = await getDb().execute(sql`
      select c.id, c.evidence_id, c.ordinal, c.heading_path, c.text, c.start_offset, c.end_offset,
             e.title, e.source, e.external_id, e.content_hash, e.url, e.expires_at,
             1 - (c.embedding <=> ${literal}::vector) as score
      from evidence_chunks c
      join evidence e on e.id = c.evidence_id and e.workspace_id = c.workspace_id
      where c.workspace_id = ${workspaceId}
        and c.embedding is not null
        and (e.expires_at is null or e.expires_at > now())
      order by c.embedding <=> ${literal}::vector
      limit ${MAX_CANDIDATES}
    `);
    return rowsOf(rows);
  } catch (error) {
    if (!isMissingColumn(error)) throw error;
    const rows = await getDb().execute(sql`
      select c.id, c.evidence_id, c.ordinal, c.heading_path, c.text,
             e.title, e.source, e.external_id, e.content_hash, e.url,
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

/** A ranked chunk, carrying everything a coalesced passage needs to cite itself. */
export type RankedChunk = {
  workspaceId: string;
  evidenceId: string;
  source: string;
  externalId: string;
  contentHash: string;
  headingPath: string;
  ordinal: number;
  text: string;
  startOffset: number | null;
  endOffset: number | null;
  url: string | null;
  title: string | null;
  score: number;
};

/**
 * The text a chunk contributes to a merged run: when it overlaps the previous
 * chunk (next.startOffset < prev.endOffset, from the tail-carry in chunking),
 * the overlapping prefix is trimmed so a sentence is never duplicated. Legacy
 * rows with null offsets fall back to exact suffix-prefix overlap detection.
 */
function appendedText(prev: RankedChunk, next: RankedChunk): string {
  if (prev.endOffset !== null && next.startOffset !== null) {
    const overlap = prev.endOffset - next.startOffset;
    if (overlap > 0) {
      // Trim the overlapping prefix; if the next chunk is fully contained in
      // the overlap it contributes nothing, so a sentence is never duplicated.
      return next.text.slice(Math.min(overlap, next.text.length));
    }
    return next.text;
  }
  // Pre-0003 rows have no offsets, but the old chunker still carried its tail
  // sentence into the next chunk. Trim that carried prefix by suffix-prefix
  // overlap so the duplicated sentence is not emitted twice.
  const overlap = suffixPrefixOverlap(prev.text, next.text);
  return overlap > 0 ? next.text.slice(overlap) : next.text;
}

/** Longest k such that `a`'s suffix equals `b`'s prefix (k >= 1), else 0. */
function suffixPrefixOverlap(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  for (let k = max; k >= 1; k -= 1) {
    if (a.endsWith(b.slice(0, k))) return k;
  }
  return 0;
}

/** Slice to at most `maxChars` without splitting a UTF-16 surrogate pair. */
function truncateText(text: string, maxChars: number): string {
  let end = Math.min(maxChars, text.length);
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** A chunk bounded to `maxChars`, keeping its endOffset an exact body slice. */
function boundedChunk(chunk: RankedChunk, maxChars: number): RankedChunk {
  if (chunk.text.length <= maxChars) return chunk;
  const text = truncateText(chunk.text, maxChars);
  return {
    ...chunk,
    text,
    endOffset: chunk.startOffset !== null ? chunk.startOffset + text.length : null,
  };
}

/**
 * Coalesces adjacent ranked chunks from the same source into bounded passages.
 * Chunks merge only when they share the workspace, evidence, content hash and
 * heading path AND their ordinals are consecutive, and only up to `maxChars`
 * total text (counting the newline separator), so a matched section never
 * becomes the whole document. Overlapping consecutive chunks are trimmed so a
 * carried sentence appears exactly once, and a single oversized chunk is
 * truncated so no emitted passage exceeds `maxChars`.
 */
export function coalesceNeighbors(
  chunks: RankedChunk[],
  maxChars: number = MAX_PASSAGE_CHARS,
): RankedChunk[] {
  const keyOf = (chunk: RankedChunk) =>
    [chunk.workspaceId, chunk.evidenceId, chunk.contentHash, chunk.headingPath].join("\u0000");

  const groups = new Map<string, RankedChunk[]>();
  for (const chunk of chunks) {
    const key = keyOf(chunk);
    const list = groups.get(key);
    if (list) list.push(chunk);
    else groups.set(key, [chunk]);
  }

  const out: RankedChunk[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.ordinal - b.ordinal);
    let run: RankedChunk[] = [];
    let runText = "";
    const flush = () => {
      if (run.length === 0) return;
      const anchor = run[0]!;
      // Only a single-chunk run is an exact body slice; a '\n'-joined run is
      // synthetic text, so its offsets cannot describe the returned string.
      out.push({
        workspaceId: anchor.workspaceId,
        evidenceId: anchor.evidenceId,
        source: anchor.source,
        externalId: anchor.externalId,
        contentHash: anchor.contentHash,
        headingPath: anchor.headingPath,
        ordinal: anchor.ordinal,
        text: runText,
        startOffset: run.length === 1 ? anchor.startOffset : null,
        endOffset: run.length === 1 ? anchor.endOffset : null,
        url: anchor.url,
        title: anchor.title,
        score: Math.max(...run.map((chunk) => chunk.score)),
      });
      run = [];
      runText = "";
    };

    for (const chunk of list) {
      if (run.length === 0) {
        const first = boundedChunk(chunk, maxChars);
        run.push(first);
        runText = first.text;
        continue;
      }
      const adjacent = chunk.ordinal === run[run.length - 1]!.ordinal + 1;
      if (!adjacent) {
        flush();
        const first = boundedChunk(chunk, maxChars);
        run = [first];
        runText = first.text;
        continue;
      }
      const appended = appendedText(run[run.length - 1]!, chunk);
      // The separator counts toward the bound, so merged text never exceeds maxChars.
      if (runText.length + 1 + appended.length > maxChars) {
        flush();
        const first = boundedChunk(chunk, maxChars);
        run = [first];
        runText = first.text;
        continue;
      }
      run.push(chunk);
      runText += `\n${appended}`;
    }
    flush();
  }
  return out;
}

/**
 * Deterministic total order for coalesced passages: highest score first, then a
 * stable identity tiebreak so ordering never depends on object identity or the
 * order chunks happened to arrive in.
 */
function byScoreDesc(a: RankedChunk, b: RankedChunk): number {
  return (
    b.score - a.score ||
    a.evidenceId.localeCompare(b.evidenceId) ||
    a.ordinal - b.ordinal ||
    a.headingPath.localeCompare(b.headingPath) ||
    (a.startOffset ?? 0) - (b.startOffset ?? 0) ||
    a.text.localeCompare(b.text)
  );
}

/**
 * Hybrid retrieval: lexical (tsvector over chunk text) and dense (pgvector
 * cosine) candidates fused with RRF, then reranked. Refusal is a first-class
 * outcome: a workspace with no live evidence gets `no_evidence`, and a
 * weaker-than-threshold top rerank score gets `low_confidence`, rather than
 * letting the model answer from noise.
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
  const liveLexical = lexical.filter((row) => !isExpired(row.expires_at));
  const byId = new Map<string, ChunkRow>();
  for (const row of liveLexical) byId.set(row.id, row);
  const lexicalIds = liveLexical.map((row) => row.id);

  let denseIds: string[] = [];
  let dense: "ok" | "skipped" = "skipped";
  try {
    const embed = deps.embed ?? ((texts: string[]) => embedTexts(texts));
    const [vector] = await embed([query]);
    if (vector && vector.length > 0) {
      const rows = await denseCandidates(input.workspaceId, vector);
      for (const row of rows) {
        if (isExpired(row.expires_at)) continue;
        if (!byId.has(row.id)) byId.set(row.id, row);
        denseIds.push(row.id);
      }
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

  // Coalesce bounded neighbors before truncating, so a matched chunk carries
  // its same-source context instead of being returned as a bare fragment.
  const rankedChunks: RankedChunk[] = kept.map(({ row, score }) => ({
    workspaceId: input.workspaceId,
    evidenceId: row.evidence_id,
    source: row.source,
    externalId: row.external_id,
    contentHash: row.content_hash,
    headingPath: row.heading_path,
    ordinal: row.ordinal,
    text: row.text,
    startOffset: row.start_offset ?? null,
    endOffset: row.end_offset ?? null,
    url: row.url ?? null,
    title: row.title ?? null,
    score,
  }));
  const coalesced = coalesceNeighbors(rankedChunks).sort(byScoreDesc);

  const limit = input.limit ?? RESULT_LIMIT;
  // Use the schema's evidence identity plus exact chunk boundaries/content,
  // not generated row UUIDs or the query-dependent retrieval rank.
  const passages: Passage[] = await Promise.all(coalesced.slice(0, limit).map(async (chunk) => ({
    passageId: `p1:${await sha256Hex(JSON.stringify([
      chunk.workspaceId, chunk.source, chunk.externalId, chunk.contentHash,
      chunk.ordinal, chunk.headingPath, chunk.text,
    ]))}`,
    workspaceId: chunk.workspaceId,
    evidenceId: chunk.evidenceId,
    contentHash: chunk.contentHash,
    ordinal: chunk.ordinal,
    headingPath: chunk.headingPath,
    text: chunk.text,
    startOffset: chunk.startOffset,
    endOffset: chunk.endOffset,
    url: chunk.url,
    score: chunk.score,
    citation: [chunk.title, chunk.headingPath].filter(Boolean).join(" › "),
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
