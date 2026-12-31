import { base64Url, randomToken } from "@/lib/agent/crypto";

import {
  GSC_OAUTH_STATE_COOKIE,
  GSC_OAUTH_STATE_TTL_SECONDS,
  GSC_ROUTE_PREFIX,
} from "./config";
import { decryptSecret, encryptSecret } from "./crypto";

const STATE_AAD = "vantage:gsc:oauth-state:v1";

/** Where the callback lands. A closed set sealed in the state, never a URL from a query. */
export const GSC_RETURN_TARGETS = ["onboarding", "seo"] as const;
export type GscReturnTo = (typeof GSC_RETURN_TARGETS)[number];

export type GscOAuthStatePayload = {
  returnTo: GscReturnTo;
  state: string;
  codeVerifier: string;
  userId: string;
  workspaceId: string;
  expiresAt: number;
};

async function codeChallengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64Url(new Uint8Array(digest));
}

export async function createGscOAuthState(input: {
  userId: string;
  workspaceId: string;
  key: string;
  now: Date;
  returnTo?: GscReturnTo;
}): Promise<{
  state: string;
  codeVerifier: string;
  codeChallenge: string;
  cookieValue: string;
}> {
  const state = randomToken("gscs");
  const codeVerifier = base64Url(
    crypto.getRandomValues(new Uint8Array(64)),
  );
  const codeChallenge = await codeChallengeFor(codeVerifier);
  const payload: GscOAuthStatePayload = {
    state,
    codeVerifier,
    userId: input.userId,
    workspaceId: input.workspaceId,
    returnTo: input.returnTo ?? "seo",
    expiresAt: input.now.getTime() + GSC_OAUTH_STATE_TTL_SECONDS * 1_000,
  };
  const cookieValue = await encryptSecret(
    JSON.stringify({ v: 1, ...payload }),
    input.key,
    STATE_AAD,
  );
  return { state, codeVerifier, codeChallenge, cookieValue };
}

/** Returns null for any malformed, tampered or expired state cookie. */
export async function readGscOAuthState(
  cookieValue: string,
  input: { key: string; now: Date },
): Promise<GscOAuthStatePayload | null> {
  let plain: string;
  try {
    plain = await decryptSecret(cookieValue, input.key, STATE_AAD);
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (record.v !== 1) return null;
  const fields = ["state", "codeVerifier", "userId", "workspaceId"] as const;
  for (const field of fields) {
    if (typeof record[field] !== "string" || record[field] === "") return null;
  }
  if (typeof record.expiresAt !== "number") return null;
  if (record.expiresAt <= input.now.getTime()) return null;
  // Cookies sealed before return targets existed go to the SEO page.
  const returnTo = GSC_RETURN_TARGETS.find((target) => target === (record.returnTo ?? "seo"));
  if (!returnTo) return null;
  return {
    returnTo,
    state: record.state as string,
    codeVerifier: record.codeVerifier as string,
    userId: record.userId as string,
    workspaceId: record.workspaceId as string,
    expiresAt: record.expiresAt,
  };
}

export function readCookie(
  cookieHeader: string | null,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    let value = part.slice(separator + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export function gscStateCookieHeader(
  value: string,
  input: { secure: boolean; maxAge?: number },
): string {
  const maxAge = input.maxAge ?? GSC_OAUTH_STATE_TTL_SECONDS;
  const attributes = [
    `${GSC_OAUTH_STATE_COOKIE}=${value}`,
    `Path=${GSC_ROUTE_PREFIX}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (input.secure) attributes.push("Secure");
  return attributes.join("; ");
}
