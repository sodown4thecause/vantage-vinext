import { memoryBackend } from "@/lib/workspace/access";

import {
  createNeonGatewayEmbedder,
  embedExemplarIfConfigured,
  targetEmbeddingText,
  type ExemplarEmbedder,
} from "./embedding";
import { retrieveNeonHybridExemplars } from "./neon-store";
import {
  selectCompactContrastExemplars,
  type ContrastTarget,
} from "./retrieval";
import { getExemplarStore, getMemoryExemplarEmbeddings } from "./store";
import type { ExemplarTargetStage, ExemplarView } from "./types";

/**
 * Learning loop #200: retrieve compact contrasts with hybrid scoring when
 * embeddings are available, falling back to Jaccard when they are not.
 * The k <= 2 cap, train-only rule and stage separation are enforced by the
 * shared selection path.
 */
export async function selectHybridContrastExemplars(
  workspaceId: string,
  target: ContrastTarget,
  options: {
    k?: 1 | 2;
    stage?: ExemplarTargetStage;
    embedder?: ExemplarEmbedder | null;
    trainExemplars?: ExemplarView[];
  } = {},
): Promise<ExemplarView[]> {
  const requested = options.k ?? 2;
  if (requested <= 0) return [];
  const k = Math.min(requested, 2) as 1 | 2;
  const stage = options.stage ?? "brief";
  const embedder =
    options.embedder === undefined
      ? createNeonGatewayEmbedder()
      : options.embedder;
  const targetEmbedding = embedder
    ? await embedExemplarIfConfigured(targetEmbeddingText(target), embedder)
    : null;
  if (!memoryBackend() && targetEmbedding) {
    const hybrid = await retrieveNeonHybridExemplars(workspaceId, target, {
      k,
      stage,
      targetEmbedding,
    });
    if (hybrid) return hybrid;
  }
  const pool =
    options.trainExemplars ?? (await getExemplarStore().learning(workspaceId));
  const embeddings = memoryBackend()
    ? getMemoryExemplarEmbeddings(workspaceId)
    : undefined;
  return selectCompactContrastExemplars(target, pool, {
    k,
    stage,
    ...(targetEmbedding ? { targetEmbedding } : {}),
    ...(embeddings ? { embeddings } : {}),
  });
}
