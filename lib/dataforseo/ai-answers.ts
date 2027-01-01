/** One live question to one answer engine (DataForSEO AI Optimization, LLM responses). */
import {
  DataForSeoRequestError,
  postDataForSeo,
  type DataForSeoClientDeps,
} from "./client";
import type { AiEngine } from "./types";

export const AI_CHECK_ESTIMATE_USD = 0.05;
const AI_CHECK_TIMEOUT_MS = 90_000;
const MAX_OUTPUT_TOKENS = 1024;

const ENGINES: Record<AiEngine, { path: string; modelEnv: string; model: string }> = {
  chatgpt: { path: "chat_gpt", modelEnv: "VANTAGE_AI_CHECK_MODEL_CHATGPT", model: "gpt-5.4-mini" },
  gemini: { path: "gemini", modelEnv: "VANTAGE_AI_CHECK_MODEL_GEMINI", model: "gemini-2.5-flash-lite" },
  perplexity: { path: "perplexity", modelEnv: "VANTAGE_AI_CHECK_MODEL_PERPLEXITY", model: "sonar" },
};

export type AiEngineAnswer = { text: string; citations: string[]; /** Missing when DataForSEO did not say. */ costUsd?: number };

const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    : [];

export async function askAiEngine(
  input: { engine: AiEngine; prompt: string; country: string | null },
  deps: DataForSeoClientDeps = {},
): Promise<AiEngineAnswer> {
  const engine = ENGINES[input.engine];
  const env = deps.env ?? process.env;
  const country = input.country ? { web_search_country_iso_code: input.country } : {};
  // Each engine accepts a different set of search fields.
  const search = {
    chatgpt: { web_search: true, force_web_search: true, ...country },
    gemini: { web_search: true },
    perplexity: country,
  }[input.engine];
  const { payload, tasks } = await postDataForSeo(
    `/v3/ai_optimization/${engine.path}/llm_responses/live`,
    [{
      user_prompt: input.prompt,
      model_name: env[engine.modelEnv]?.trim() || engine.model,
      max_output_tokens: MAX_OUTPUT_TOKENS,
      ...search,
    }],
    `ai_answer_${input.engine}`,
    { ...deps, timeoutMs: deps.timeoutMs ?? AI_CHECK_TIMEOUT_MS },
  );

  const texts: string[] = [];
  const citations: string[] = [];
  let costUsd: number | undefined;
  const total = typeof payload.cost === "number" && Number.isFinite(payload.cost) && payload.cost >= 0 ? payload.cost : undefined;
  costUsd = total;
  for (const task of list(tasks)) {
    if (total === undefined && typeof task.cost === "number" && Number.isFinite(task.cost) && task.cost >= 0) {
      costUsd = (costUsd ?? 0) + task.cost;
    }
    if (typeof task.status_code === "number" && task.status_code !== 20000) {
      throw new DataForSeoRequestError(`DataForSEO task failed with status ${task.status_code}`, true, costUsd);
    }
    // Perplexity's search_results are not citations, so only message annotations count.
    for (const result of list(task.result)) {
      for (const item of list(result.items)) {
        if (item.type !== "message") continue;
        for (const section of list(item.sections)) {
          if (section.type !== "text" || typeof section.text !== "string") continue;
          texts.push(section.text);
          for (const note of list(section.annotations)) {
            if (typeof note.url === "string") citations.push(note.url);
          }
        }
      }
    }
  }
  const text = texts.join("\n").trim();
  if (!text) {
    throw new DataForSeoRequestError("DataForSEO returned no answer text", true, costUsd);
  }
  return { text, citations, ...(costUsd === undefined ? {} : { costUsd }) };
}
