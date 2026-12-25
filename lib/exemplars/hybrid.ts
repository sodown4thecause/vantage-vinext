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
    ? await embedExemplarIfConfigured(
        targetEmbeddingText(target),
        options.embedder === undefined ? undefined : embedder,
        workspaceId,
      )
    : null;
  const pool =
    options.trainExemplars ?? (await getExemplarStore().learning(workspaceId));
  if (!options.trainExemplars && !memoryBackend() && targetEmbedding) {
    const hybrid = await retrieveNeonHybridExemplars(workspaceId, target, {
      k,
      stage,
      targetEmbedding,
    });
    if (hybrid && hybrid.length) {
      // Merge lexical/fallback candidates so eligible unembedded exemplars are
      // not silently dropped when only some rows have vectors.
      const fallback = selectCompactContrastExemplars(target, pool, { k, stage });
      const merged = [...hybrid];
      for (const item of fallback) {
        if (!merged.some((existing) => existing.id === item.id)) merged.push(item);
      }
      return merged.slice(0, k);
    }
  }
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
