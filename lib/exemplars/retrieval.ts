/**
 * Slice 2 compact contrast retrieval (docs/thewayforward.md, PR #118).
 *
 * The moat mechanic: the store grows, judgment compounds, the prompt budget
 * stays FLAT. Select at most k (1..2) contrast exemplars by thread similarity
 * at prompt time — never stuff the prompt (the long-rubric failure in
 * disguise). Strictly eligible TRAIN-split exemplars; holdout never leaks.
 * Popularity metrics play no part. When a target embedding and per-exemplar
 * embeddings are supplied the score is communityMatch + 2·cosine +
 * 0.3·lexicalJaccard + tagJaccard; without embeddings it falls back to the
 * original overlap-only Jaccard score (communityMatch + lexical + tagJaccard).
 */
import { eligibleForLearning } from "./store";
import { cosineSimilarity } from "./embedding";
import type { ExemplarTargetStage, ExemplarView } from "./types";

export type ContrastTarget = {
  community: string;
  title?: string;
  text?: string;
  tags?: string[];
};

export type ExemplarEmbeddingLookup =
  | Map<string, number[] | null | undefined>
  | Record<string, number[] | null | undefined>;

function embeddingFor(
  lookup: ExemplarEmbeddingLookup | undefined,
  id: string,
): number[] | null {
  if (!lookup) return null;
  const value = lookup instanceof Map ? lookup.get(id) : lookup[id];
  return Array.isArray(value) && value.length > 0 ? value : null;
}

/** Lowercase alphanumeric tokens, len >= 2; deterministic and model-free. */
function tokenSet(...texts: (string | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const text of texts) {
    for (const word of (text ?? "").toLowerCase().split(/[^a-z0-9]+/)) {
      if (word.length >= 2) out.add(word);
    }
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

/**
 * Mechanical compactness: k is clamped to <= 2 no matter what a caller
 * passes. Hybrid score (when both embeddings exist) or Jaccard fallback
 * (otherwise) is used; zero-score exemplars are dropped, ties break
 * createdAt asc then id asc. Returns structuredClone copies, never live
 * references.
 *
 * Stage separation: the default `brief` stage never returns gate-stage
 * exemplars, no_reply exemplars or exemplars without an excerpt, so gate
 * training examples can never occupy the k<=2 brief-contrast slots. Pass
 * `{ stage: "gate" }` to select gate-stage exemplars instead.
 */
export function selectCompactContrastExemplars(
  target: ContrastTarget,
  trainExemplars: ExemplarView[],
  options: {
    k?: 1 | 2;
    stage?: ExemplarTargetStage;
    /** Per-exemplar embeddings; missing entries fall back to Jaccard. */
    embeddings?: ExemplarEmbeddingLookup;
    /** Target embedding; absent means the Jaccard path. */
    targetEmbedding?: number[] | null;
  } = {},
): ExemplarView[] {
  const k = Math.max(0, Math.min(options.k ?? 2, 2));
  const stage = options.stage ?? "brief";
  const targetTokens = tokenSet(target.title, target.text, ...(target.tags ?? []));
  const targetTags = new Set((target.tags ?? []).map((tag) => tag.toLowerCase()));
  const targetCommunity = target.community.toLowerCase();
  const targetEmbedding = options.targetEmbedding ?? null;

  return trainExemplars
    .filter((view) => view.split === "train" && eligibleForLearning(view))
    .filter((view) => {
      if (stage === "gate") return view.targetStage === "gate";
      return (
        view.targetStage !== "gate" &&
        view.judgment !== "no_reply" &&
        view.excerpt.trim().length > 0
      );
    })
    .map((view) => {
      const communityMatch =
        view.source.community.toLowerCase() === targetCommunity ? 2 : 0;
      const exemplarTokens = tokenSet(view.excerpt, view.why, ...view.tags);
      const exemplarTags = new Set(view.tags.map((tag) => tag.toLowerCase()));
      const lexical = jaccard(targetTokens, exemplarTokens);
      const tagScore = jaccard(targetTags, exemplarTags);
      const embedding = embeddingFor(options.embeddings, view.id);
      const cosine =
        targetEmbedding && embedding
          ? cosineSimilarity(targetEmbedding, embedding)
          : null;
      // Hybrid score when both vectors exist; Jaccard fallback otherwise.
      const score =
        cosine !== null
          ? communityMatch + 2 * Math.max(0, cosine) + 0.3 * lexical + tagScore
          : communityMatch + lexical + tagScore;
      return { view, score };
    })
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.view.createdAt.localeCompare(b.view.createdAt) ||
        a.view.id.localeCompare(b.view.id),
    )
    .slice(0, k)
    .map(({ view }) => structuredClone(view));
}
