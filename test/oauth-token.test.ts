import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeWithDb } from "./helpers/db";
import { inArray, like } from "drizzle-orm";

import { POST as revokeRoute } from "@/app/oauth/revoke/route";
import { POST as tokenRoute } from "@/app/oauth/token/route";
import {
  AGENT_READ_SCOPE,
  agentOrigin,
  agentTokenPepper,
} from "@/lib/agent/config";
import { base64Url } from "@/lib/agent/crypto";
import { issueAuthorizationCode } from "@/lib/agent/oauth/flow";
import { drizzleAgentStore } from "@/lib/agent/oauth/store";
import { getDb } from "@/lib/db/client";
import {
  oauthAuthorizationCodes,
  oauthClients,
  oauthTokens,
  usageEvents,
} from "@/lib/db/schema";

const REDIRECT = "http://localhost:33418/callback";
const clientIds: string[] = [];

type TokenBody = {
  access_token?: string;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  expires_in?: number;
  error?: string;
};

function form(fields: Record<string, string>): Request {
  return new Request("http://localhost:3000/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
}

async function createClient(): Promise<string> {
  const clientId = crypto.randomUUID();
  clientIds.push(clientId);
  await getDb().insert(oauthClients).values({
    clientId,
    clientName: "Claude Code",
    redirectUris: [REDIRECT],
  });
  return clientId;
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

async function issueCode(clientId: string, challenge: string): Promise<string> {
  return issueAuthorizationCode(drizzleAgentStore(), {
    clientId,
    userId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    scopes: [AGENT_READ_SCOPE],
    redirectUri: REDIRECT,
    codeChallenge: challenge,
    pepper: agentTokenPepper(),
    now: new Date(),
  });
}

async function exchange(fields: Record<string, string>) {
  const res = await tokenRoute(form(fields));
  return { res, body: (await res.json()) as TokenBody };
}

beforeEach(() => {
  process.env.AGENT_REGISTRATION_ENABLED = "true";
});

afterEach(() => {
  process.env.AGENT_REGISTRATION_ENABLED = "false";
});

afterAll(async () => {
  if (clientIds.length === 0) return;
  await getDb().delete(oauthTokens).where(inArray(oauthTokens.clientId, clientIds));
  await getDb()
    .delete(oauthAuthorizationCodes)
    .where(inArray(oauthAuthorizationCodes.clientId, clientIds));
  await getDb().delete(oauthClients).where(inArray(oauthClients.clientId, clientIds));
  // Audit rows are keyed by client id inside the JSON payload.
  for (const clientId of clientIds) {
    await getDb()
      .delete(usageEvents)
      .where(like(usageEvents.kind, "agent.%"))
      .catch(() => undefined);
    break;
  }
});

describeWithDb("POST /oauth/token", () => {
  it("exchanges a code once and reports the granted scope", async () => {
    const clientId = await createClient();
    const { verifier, challenge } = await pkce();
    const code = await issueCode(clientId, challenge);

    const ok = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(ok.res.status).toBe(200);
    expect(ok.body.access_token).toMatch(/^vat_/);
    expect(ok.body.refresh_token).toMatch(/^vrt_/);
    expect(ok.body.token_type).toBe("Bearer");
    expect(ok.body.scope).toBe(AGENT_READ_SCOPE);
    expect(ok.res.headers.get("cache-control")).toBe("no-store");

    const replay = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(replay.res.status).toBe(400);
    expect(replay.body.error).toBe("invalid_grant");
  });

  it("rejects a wrong verifier or a mismatched redirect_uri", async () => {
    const clientId = await createClient();
    const { verifier, challenge } = await pkce();
    const code = await issueCode(clientId, challenge);

    const wrongVerifier = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: "z".repeat(64),
    });
    expect(wrongVerifier.body.error).toBe("invalid_grant");

    // The code was consumed by the failed attempt above? No: PKCE is checked
    // after the atomic consume, so a fresh code is needed to test the URI.
    const code2 = await issueCode(clientId, challenge);
    const wrongUri = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code: code2,
      redirect_uri: "https://evil.test/cb",
      code_verifier: verifier,
    });
    expect(wrongUri.body.error).toBe("invalid_grant");
  });

  it("rotates on refresh and kills the whole family when one is replayed", { timeout: 20_000 }, async () => {
    const clientId = await createClient();
    const { verifier, challenge } = await pkce();
    const code = await issueCode(clientId, challenge);
    const first = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(first.res.status).toBe(200);

    const second = await exchange({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: first.body.refresh_token ?? "",
    });
    expect(second.res.status).toBe(200);
    expect(second.body.refresh_token).not.toBe(first.body.refresh_token);

    // Replaying the rotated-away token is treated as theft.
    const replay = await exchange({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: first.body.refresh_token ?? "",
    });
    expect(replay.body.error).toBe("invalid_grant");

    // ...so the replacement dies too, and the user must re-authorize.
    const survivor = await exchange({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: second.body.refresh_token ?? "",
    });
    expect(survivor.body.error).toBe("invalid_grant");
  });

  it("refuses a refresh token that belongs to another client", async () => {
    const clientId = await createClient();
    const otherClientId = await createClient();
    const { verifier, challenge } = await pkce();
    const code = await issueCode(clientId, challenge);
    const issued = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });

    const stolen = await exchange({
      grant_type: "refresh_token",
      client_id: otherClientId,
      refresh_token: issued.body.refresh_token ?? "",
    });
    expect(stolen.body.error).toBe("invalid_grant");
  });

  it("rejects an unsupported grant and a missing client_id", async () => {
    const unsupported = await exchange({
      grant_type: "password",
      client_id: crypto.randomUUID(),
    });
    expect(unsupported.res.status).toBe(400);
    expect(unsupported.body.error).toBe("unsupported_grant_type");

    const noClient = await exchange({ grant_type: "refresh_token" });
    expect(noClient.body.error).toBe("invalid_client");
  });

  it("binds issued tokens to this deployment's audience", async () => {
    const clientId = await createClient();
    const { verifier, challenge } = await pkce();
    const code = await issueCode(clientId, challenge);
    const issued = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });

    const store = drizzleAgentStore();
    const { hashSecret } = await import("@/lib/agent/crypto");
    const record = await store.findToken(
      await hashSecret(issued.body.access_token ?? "", agentTokenPepper()),
    );
    expect(record?.audience).toBe(agentOrigin());
  });
});

describeWithDb("POST /oauth/revoke", () => {
  it("answers 200 for unknown tokens and kills a live one", async () => {
    const clientId = await createClient();
    const { verifier, challenge } = await pkce();
    const code = await issueCode(clientId, challenge);
    const issued = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });

    const unknown = await revokeRoute(form({ token: "vrt_nope" }));
    expect(unknown.status).toBe(200);

    const revoked = await revokeRoute(
      form({ token: issued.body.refresh_token ?? "" }),
    );
    expect(revoked.status).toBe(200);

    const afterRevoke = await exchange({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: issued.body.refresh_token ?? "",
    });
    expect(afterRevoke.body.error).toBe("invalid_grant");
  });
});
