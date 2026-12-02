/**
 * Model ids are configuration, not code: Workers AI hosts several embedding
 * generations and the draft model is a cost/latency choice.
 */
export const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";

/**
 * bge-base-en-v1.5 returns 768 floats, which is the width of
 * `evidence_chunks.embedding` and of the HNSW index. Changing one without the
 * other silently corrupts retrieval, so a mismatch is an error, not a coercion.
 */
export const EMBEDDING_DIMENSIONS = 768;

export const RERANK_MODEL = "@cf/baai/bge-reranker-base";

/** Drafts only; the human sends them. Override with VANTAGE_DRAFT_MODEL. */
export function draftModel(env: Record<string, string | undefined> = process.env): string {
  return env.VANTAGE_DRAFT_MODEL?.trim() || "@cf/meta/llama-3.1-8b-instruct";
}

/**
 * Reranker score below which retrieval refuses rather than answering from weak
 * passages. bge-reranker-base scores are logits squashed by the platform into
 * 0..1 relevance; 0.35 keeps clearly irrelevant corpora out while accepting
 * paraphrase matches. Calibrate against test/fixtures/rag/golden.json.
 */
export const REFUSAL_THRESHOLD = 0.35;

/** Candidates kept after fusion, before reranking. */
export const FUSION_KEEP = 20;
/** Passages returned to the model. */
export const RESULT_LIMIT = 8;
/** RRF rank constant from the parent spec. */
export const RRF_K = 60;
/**
 * A fixed per-passage character bound (~two chunk budgets): every emitted
 * passage is capped at this length regardless of the source document's size.
 */
export const MAX_PASSAGE_CHARS = 3200;
