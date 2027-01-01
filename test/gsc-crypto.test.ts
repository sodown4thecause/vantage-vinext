import { describe, expect, it } from "vitest";

import {
  GSC_OAUTH_STATE_COOKIE,
  GSC_OAUTH_STATE_TTL_SECONDS,
} from "@/lib/integrations/google-search-console/config";
import {
  decryptSecret,
  encryptSecret,
} from "@/lib/integrations/google-search-console/crypto";
import {
  createGscOAuthState,
  gscStateCookieHeader,
  readCookie,
  readGscOAuthState,
} from "@/lib/integrations/google-search-console/oauth-state";

const KEY = Buffer.alloc(32, 7).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 9).toString("base64");
const AAD = "test-aad";

describe("GSC secret encryption", () => {
  it("round-trips AES-256-GCM ciphertext with a fresh IV each time", async () => {
    const first = await encryptSecret("refresh-token-value", KEY, AAD);
    const second = await encryptSecret("refresh-token-value", KEY, AAD);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(first).not.toContain("refresh-token-value");
    expect(await decryptSecret(first, KEY, AAD)).toBe("refresh-token-value");
  });

  it("rejects wrong key, wrong AAD, tampering and malformed payloads", async () => {
    const value = await encryptSecret("secret", KEY, AAD);
    await expect(decryptSecret(value, OTHER_KEY, AAD)).rejects.toThrow();
    await expect(decryptSecret(value, KEY, "other-aad")).rejects.toThrow();
    const parts = value.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}${
      parts[2].endsWith("AA") ? "AB" : "AA"
    }`;
    await expect(decryptSecret(tampered, KEY, AAD)).rejects.toThrow();
    await expect(decryptSecret("not-a-ciphertext", KEY, AAD)).rejects.toThrow();
  });

  it("rejects a key that is not 32 bytes", async () => {
    const short = Buffer.alloc(16, 1).toString("base64");
    await expect(encryptSecret("secret", short, AAD)).rejects.toThrow(/32 bytes/);
  });
});

describe("GSC OAuth state cookie", () => {
  const now = new Date("2026-12-29T08:00:00.000Z");

  it("creates a PKCE pair and an encrypted cookie that round-trips", async () => {
    const created = await createGscOAuthState({
      userId: "user-1",
      workspaceId: "workspace-1",
      key: KEY,
      now,
    });
    expect(created.state).toMatch(/^gscs_/);
    expect(created.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(created.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.cookieValue).not.toContain(created.codeVerifier);
    expect(created.cookieValue).not.toContain("user-1");

    const read = await readGscOAuthState(created.cookieValue, {
      key: KEY,
      now: new Date(now.getTime() + 1_000),
    });
    expect(read).toMatchObject({
      state: created.state,
      codeVerifier: created.codeVerifier,
      userId: "user-1",
      workspaceId: "workspace-1",
    });
  });

  it("rejects tampered, wrong-key and expired state cookies", async () => {
    const created = await createGscOAuthState({
      userId: "user-1",
      workspaceId: "workspace-1",
      key: KEY,
      now,
    });
    expect(
      await readGscOAuthState(`${created.cookieValue}x`, { key: KEY, now }),
    ).toBeNull();
    expect(
      await readGscOAuthState(created.cookieValue, { key: OTHER_KEY, now }),
    ).toBeNull();
    expect(
      await readGscOAuthState(created.cookieValue, {
        key: KEY,
        now: new Date(now.getTime() + (GSC_OAUTH_STATE_TTL_SECONDS + 1) * 1_000),
      }),
    ).toBeNull();
  });

  it("builds and reads the HttpOnly state cookie", () => {
    const header = gscStateCookieHeader("value", { secure: true });
    expect(header).toContain(`${GSC_OAUTH_STATE_COOKIE}=value`);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Secure");
    expect(header).toContain(`Max-Age=${GSC_OAUTH_STATE_TTL_SECONDS}`);
    expect(readCookie(`other=1; ${GSC_OAUTH_STATE_COOKIE}=value; another=2`, GSC_OAUTH_STATE_COOKIE)).toBe("value");
    expect(readCookie("other=1", GSC_OAUTH_STATE_COOKIE)).toBeNull();
  });
});
