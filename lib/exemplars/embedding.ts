import type { AdapterEnv } from "@/lib/env";
import { createDailyCapGate } from "@/lib/jobs/spend-cap";
import type { ExemplarView } from "./types";

/**
 * Learning loop #200: exemplar embeddings via Neon AI Gateway.
 * The same model/dimensions as neondatabase/examples with-hybrid-search-api
 * (qwen3-embedding-0-6b, 1024 dims) so pgvector halfvec columns match.
 */
export const EXEMPLAR_EMBEDDING_MODEL = "qwen3-embedding-0-6b";
export const EXEMPLAR_EMBEDDING_DIMENSIONS = 1024;
/** Small reservation for one embedding call; still counted by the daily cap. */
export const EXEMPLAR_EMBEDDING_ESTIMATE_USD = 0.0001;

export type ExemplarEmbedder = (text: string) => Promise<number[]>;

export function exemplarEmbeddingText(
  view: Pick<ExemplarView, "excerpt" | "why">,
): string {
  return `${view.excerpt}\n${view.why}`.trim();
}

export function targetEmbeddingText(target: {
  title?: string;
  text?: string;
  tags?: string[];
}): string {
  return [target.title, target.text, ...(target.tags ?? [])]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join("\n")
    .trim();
}

export function createNeonGatewayEmbedder(
  env: Record<string, string | undefined> = process.env,
): ExemplarEmbedder | null {
  const baseUrl = env.NEON_AI_GATEWAY_BASE_URL?.trim().replace(/\/+$/, "");
  const token = env.NEON_AI_GATEWAY_TOKEN?.trim();
  if (!baseUrl || !token) return null;
  return async (text: string) => {
    const response = await fetch(`${baseUrl}/v1/embeddings`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: EXEMPLAR_EMBEDDING_MODEL,
        input: [text],
        encoding_format: "float",
      }),
    });
    if (!response.ok) {
      throw new Error(`embedding request failed (${response.status})`);
    }
    const body = (await response.json()) as {
      data?: Array<{ embedding?: unknown }>;
    };
    const vector = body.data?.[0]?.embedding;
    if (
      !Array.isArray(vector) ||
      vector.length !== EXEMPLAR_EMBEDDING_DIMENSIONS ||
      !vector.every((value) => typeof value === "number" && Number.isFinite(value))
    ) {
      throw new Error("embedding response had an unexpected shape");
    }
    return vector as number[];
  };
}

/**
 * Default embedder routed through the workspace daily spend gate. Custom
 * embedders injected by tests bypass the provider call entirely.
 */
export function createGatedExemplarEmbedder(
  workspaceId: string | undefined,
  env: Record<string, string | undefined> = process.env,
): ExemplarEmbedder | null {
  if (!workspaceId) return null;
  const raw = createNeonGatewayEmbedder(env);
  if (!raw) return null;
  const cap = createDailyCapGate(workspaceId, env as AdapterEnv);
  return async (text: string) =>
    cap.gate(
      {
        context: { workspaceId, sourceKey: "exemplar_embedding" },
        provider: "neon-gateway",
        action: "exemplar_embedding",
        estimateUsd: EXEMPLAR_EMBEDDING_ESTIMATE_USD,
      },
      async () => ({ value: await raw(text) }),
    );
}

/** Best-effort: missing gateway env, spend denial or provider error leaves the row unembedded. */
export async function embedExemplarIfConfigured(
  text: string,
  embedder?: ExemplarEmbedder | null,
  workspaceId?: string,
): Promise<number[] | null> {
  if (!text.trim()) return null;
  try {
    const fn =
      embedder === undefined
        ? createGatedExemplarEmbedder(workspaceId)
        : embedder;
    if (!fn) return null;
    const vector = await fn(text);
    if (
      !Array.isArray(vector) ||
      vector.length !== EXEMPLAR_EMBEDDING_DIMENSIONS ||
      !vector.every((value) => typeof value === "number" && Number.isFinite(value))
    ) {
      return null;
    }
    return vector;
  } catch {
    return null;
  }
}

export function cosineSimilarity(
  a: readonly number[],
  b: readonly number[],
): number | null {
  if (!a.length || a.length !== b.length) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return null;
  const value = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number.isFinite(value) ? value : null;
}
