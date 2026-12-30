import { neon } from "@neon/ai-sdk-provider";
import { generateText } from "ai";

export const DEFAULT_NEON_GATEWAY_MODEL = "deepseek-v4-1-flash-1017";

export type NeonGatewayEnv = Record<string, string | undefined>;

export type NeonGatewayModel = {
  id: string;
  name?: string;
  owned_by?: string;
  enabled?: boolean;
};

export function neonGatewayModel(env: NeonGatewayEnv = process.env): string {
  return env.NEON_AI_GATEWAY_MODEL?.trim() || DEFAULT_NEON_GATEWAY_MODEL;
}

/** Resolves the chat/planner model id used by the workspace and SEO planner. */
export function chatModelId(env: NeonGatewayEnv = process.env): string {
  return env.VANTAGE_CHAT_MODEL?.trim() || neonGatewayModel(env);
}

/** Creates the Neon gateway chat model for the resolved workspace model id. */
export function neonChatModel(env: NeonGatewayEnv = process.env) {
  return neon(chatModelId(env));
}

function requireNeonGatewayEnv(env: NeonGatewayEnv): { baseUrl: string; token: string } {
  const baseUrl = env.NEON_AI_GATEWAY_BASE_URL?.trim().replace(/\/+$/, "");
  const token = env.NEON_AI_GATEWAY_TOKEN?.trim();
  if (!baseUrl || !token) {
    throw new Error(
      "Missing NEON_AI_GATEWAY_BASE_URL or NEON_AI_GATEWAY_TOKEN. Run `neon deploy` to pull gateway credentials.",
    );
  }
  return { baseUrl, token };
}

export async function listNeonGatewayModels(
  env: NeonGatewayEnv = process.env,
): Promise<NeonGatewayModel[]> {
  const { baseUrl, token } = requireNeonGatewayEnv(env);
  const res = await fetch(`${baseUrl}/v1/models`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Neon AI Gateway /v1/models failed (${res.status})`);
  const body = (await res.json()) as { data?: NeonGatewayModel[] };
  return Array.isArray(body.data) ? body.data : [];
}

export async function generateNeonReply(
  prompt: string,
  modelId: string = neonGatewayModel(),
  limits: { maxRetries?: number; maxOutputTokens?: number; abortSignal?: AbortSignal } = {},
): Promise<string> {
  const { text } = await generateText({ model: neon(modelId), prompt, ...limits });
  return text;
}
