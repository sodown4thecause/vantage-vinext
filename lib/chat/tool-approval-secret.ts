/**
 * Server-only HMAC secret for AI SDK tool approval requests.
 *
 * Production fails closed unless a strong secret is configured. The
 * deterministic fallback exists only for explicit local memory/tests so
 * approval signatures cannot silently weaken a deployed backend.
 */
export const MIN_TOOL_APPROVAL_SECRET_LENGTH = 32;

const LOCAL_FALLBACK_SECRET =
  "local-memory-tool-approval-secret-not-for-production-use";

type Env = Record<string, string | undefined>;

function strongSecret(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length < MIN_TOOL_APPROVAL_SECRET_LENGTH) {
    return undefined;
  }
  return trimmed;
}

export function resolveToolApprovalSecret(env: Env = process.env): string {
  const configured =
    strongSecret(env.TOOL_APPROVAL_SECRET) ??
    strongSecret(env.BETTER_AUTH_SECRET) ??
    strongSecret(env.AUTH_SECRET);
  if (configured) return configured;

  const isProduction = env.NODE_ENV === "production";
  const isLocalMemory = env.VANTAGE_BACKEND === "memory";
  const isTest = env.NODE_ENV === "test" || env.VITEST === "true";
  if (!isProduction && (isLocalMemory || isTest)) {
    return LOCAL_FALLBACK_SECRET;
  }

  // Never include candidate secret values or environment details here.
  throw new Error("Tool approval secret is not configured.");
}
