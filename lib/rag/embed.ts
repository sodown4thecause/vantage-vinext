import { getAi, type AiBinding } from "@/lib/rag/ai";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "@/lib/rag/models";

/** Workers AI accepts a bounded batch; larger inputs must be chunked. */
const BATCH_SIZE = 50;

/**
 * Embeds passages for the `evidence_chunks.embedding` column. A dimension
 * mismatch throws rather than being stored: pgvector would accept a shorter
 * vector silently and cosine distance against it would be meaningless.
 */
export async function embedTexts(
  texts: string[],
  ai: AiBinding | null = null,
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const binding = ai ?? (await getAi());
  if (!binding) {
    throw new Error("Workers AI is not available; embeddings need the AI binding.");
  }

  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    const response = (await binding.run(EMBEDDING_MODEL, { text: batch })) as {
      data?: number[][];
    };
    const rows = response?.data;
    if (!Array.isArray(rows) || rows.length !== batch.length) {
      throw new Error("Workers AI returned an unexpected embedding response.");
    }
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== EMBEDDING_DIMENSIONS) {
        throw new Error(
          `Embedding width ${row?.length ?? 0} does not match ${EMBEDDING_DIMENSIONS}.`,
        );
      }
      vectors.push(row);
    }
  }
  return vectors;
}
