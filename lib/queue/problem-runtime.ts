import {
  decideQuestions,
  resolveDecisionModelId,
  type DecideFn,
} from "@/lib/ai/decision";
import { embedTexts } from "@/lib/rag/embed";
import {
  createGatewayClusterSynthesizer,
  type SynthesizeClusterFn,
} from "@/lib/queue/cluster-synthesis";
import type { SemanticEmbedFn } from "@/lib/queue/semantic-clusters";
import type { ProblemPipelineDeps } from "@/lib/queue/problem-pipeline";

/**
 * Production adapters for the problem-clustering pipeline.
 *
 * Semantic merge uses the existing Workers AI embedding binding when present;
 * without it the semantic module records an honest degraded status and keeps
 * the deterministic groups. Model synthesis/coherence call the Neon AI Gateway
 * only when `VANTAGE_PROBLEM_MODEL_ANALYSIS` is explicitly enabled, so the
 * default queue/workspace path makes no live synthesis calls until the spend
 * gate is approved and configured. Tests inject fakes or omit the flag.
 */

export const PROBLEM_MODEL_ANALYSIS_ENV = "VANTAGE_PROBLEM_MODEL_ANALYSIS";

export type ProblemRuntimeEnv = Record<string, string | undefined>;

export function problemModelAnalysisEnabled(
  env: ProblemRuntimeEnv = process.env,
): boolean {
  const raw = env[PROBLEM_MODEL_ANALYSIS_ENV]?.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes" || raw === "on";
}

/**
 * Merge Worker bindings (string values only) over process.env. In Node tests
 * `cloudflare:workers` is absent, so process.env is the whole runtime.
 */
export async function readProblemRuntimeEnv(): Promise<ProblemRuntimeEnv> {
  const env: ProblemRuntimeEnv = { ...process.env };
  try {
    const worker = (await import("cloudflare:workers")) as unknown as {
      env?: Record<string, unknown>;
    };
    for (const [key, value] of Object.entries(worker.env ?? {})) {
      if (typeof value === "string") env[key] = value;
    }
  } catch {
    // Not running in workerd; process.env is all we have.
  }
  return env;
}

export type ProblemRuntimeOptions = {
  env?: ProblemRuntimeEnv;
  embed?: SemanticEmbedFn;
  synthesize?: SynthesizeClusterFn;
  decide?: DecideFn;
  /** Optional chat model id for the built-in gateway synthesizer. */
  synthesisModelId?: string;
  /** Optional decision model id for coherence/opportunity calls. */
  decisionModelId?: string;
  /** Explicit override for tests/configuration; defaults to the env gate. */
  modelAnalysis?: boolean;
  semanticThreshold?: number;
  coherenceThreshold?: number;
  opportunityThreshold?: number;
};

/**
 * Build runtime pipeline dependencies. Embeddings are always wired (and
 * degrade safely when Workers AI is unavailable). Synthesis/coherence are
 * enabled only by the explicit env gate or an injected function.
 */
export function createProblemRuntimeDeps(
  options: ProblemRuntimeOptions = {},
): ProblemPipelineDeps {
  const env = options.env ?? process.env;
  const deps: ProblemPipelineDeps = {
    embed: options.embed ?? ((texts) => embedTexts(texts)),
    env,
    ...(options.semanticThreshold !== undefined
      ? { semanticThreshold: options.semanticThreshold }
      : {}),
    ...(options.coherenceThreshold !== undefined
      ? { coherenceThreshold: options.coherenceThreshold }
      : {}),
    ...(options.opportunityThreshold !== undefined
      ? { opportunityThreshold: options.opportunityThreshold }
      : {}),
  };

  if (options.synthesize) deps.synthesize = options.synthesize;
  if (options.decide) deps.decide = options.decide;

  const modelAnalysis =
    options.modelAnalysis ?? problemModelAnalysisEnabled(env);
  if (modelAnalysis) {
    if (!deps.synthesize) {
      deps.synthesize = createGatewayClusterSynthesizer({
        ...(options.synthesisModelId !== undefined
          ? { modelId: options.synthesisModelId }
          : {}),
        env,
      });
    }
    if (!deps.decide) {
      deps.decide = (input) => decideQuestions(input);
    }
    if (!deps.decisionModelId) {
      deps.decisionModelId =
        options.decisionModelId ?? resolveDecisionModelId(undefined, env);
    }
  }

  return deps;
}

const PIPELINE_DEP_FIELDS = [
  "embed",
  "semanticThreshold",
  "synthesize",
  "decide",
  "modelId",
  "synthesisModelId",
  "decisionModelId",
  "coherenceThreshold",
  "opportunityThreshold",
  "env",
] as const;

/**
 * Runtime defaults with explicit caller/test overrides taking precedence.
 * Only pipeline fields are copied, so loader/clock dependencies on service
 * call sites never leak into the pipeline options.
 */
export function resolveProblemRuntimeDeps(
  provided: ProblemPipelineDeps = {},
  env?: ProblemRuntimeEnv,
): ProblemPipelineDeps {
  const synthesisModelId = provided.synthesisModelId ?? provided.modelId;
  const decisionModelId = provided.decisionModelId ?? provided.modelId;
  const resolved = createProblemRuntimeDeps({
    env: provided.env ?? env ?? process.env,
    ...(synthesisModelId !== undefined ? { synthesisModelId } : {}),
    ...(decisionModelId !== undefined ? { decisionModelId } : {}),
  });
  for (const field of PIPELINE_DEP_FIELDS) {
    const value = provided[field];
    if (value !== undefined) {
      (resolved as Record<string, unknown>)[field] = value;
    }
  }
  return resolved;
}
