import { beforeEach, describe, expect, it } from "vitest";
import { describeWithDb } from "./helpers/db";

import {
  isAllowedRedirectUri,
  normalizeRedirectUris,
} from "@/lib/agent/oauth/redirect";

/**
 * Task 5 — RFC 7591 dynamic client registration, public clients only.
 * Pinned behaviours: exact redirect matching (no fragments, no credentials,
 * https or loopback http), 201 with a UUID client_id and no secret, 400 with an
 * RFC 6749 error body otherwise, and a per-IP registration cap.
 */

const hasDatabase = Boolean(process.env.TEST_DATABASE_URL);
if (!hasDatabase) {
  console.warn(
    "[oauth-register] TEST_DATABASE_URL is not set — registration tests are SKIPPED, not passing.",
  );
}
const itDb = hasDatabase ? it : it.skip;

/** Unique IP per test so the 3/min cap in one test cannot starve another. */
let ipCounter = 0;
/**
 * One random address block per run: the rate-limit window lives in
 * `usage_events`, a minute outlives the process, so a fixed sequence would let
 * a previous run's rows starve this one.
 */
const runBlock = Math.floor(Math.random() * 200) + 1;
function nextIp(): string {
  ipCounter += 1;
  return `203.0.${runBlock}.${ipCounter}`;
}

async function register(body: unknown, ip = nextIp()) {
  const { POST } = await import("@/app/oauth/register/route");
  return POST(
    new Request("http://localhost:3000/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify(body),
    }),
  );
}

// A fresh pepper per run keeps the hashed-IP rate-limit keys distinct from any
// earlier run, so a previous run's usage_events rows cannot trip this one.
process.env.AGENT_TOKEN_PEPPER = crypto.randomUUID();

beforeEach(() => {
  process.env.AGENT_REGISTRATION_ENABLED = "true";
});

describe("redirect URI validation", () => {
  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "https://evil.test/cb#frag",
    "http://vantage.app/cb",
    "https://user:pass@evil.test/cb",
    "/relative/cb",
    "https://",
    "",
  ])("rejects %s", (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(false);
  });

  it.each([
    "https://claude.ai/api/mcp/auth_callback",
    "http://localhost:33418/callback",
    "http://127.0.0.1:8976/oauth/callback",
    "http://[::1]:4321/cb",
  ])("accepts %s", (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(true);
  });

  it("deduplicates and rejects an empty or oversized list", () => {
    expect(normalizeRedirectUris(["http://localhost:1/cb", "http://localhost:1/cb"])).toEqual([
      "http://localhost:1/cb",
    ]);
    expect(normalizeRedirectUris([])).toBeNull();
    expect(normalizeRedirectUris("http://localhost:1/cb")).toBeNull();
    expect(
      normalizeRedirectUris(Array.from({ length: 6 }, (_, i) => `http://localhost:${i + 1}/cb`)),
    ).toBeNull();
  });
});

describeWithDb("POST /oauth/register", () => {
  itDb("registers a public client with a UUID id and no secret", async () => {
    const res = await register({
      client_name: "Claude Code",
      redirect_uris: ["http://localhost:33418/callback"],
      token_endpoint_auth_method: "none",
      scope: "vantage.read vantage.draft",
    });

    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      client_id: string;
      client_name: string;
      redirect_uris: string[];
      token_endpoint_auth_method: string;
      client_secret?: string;
      scope: string;
    };
    expect(body.client_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.client_name).toBe("Claude Code");
    expect(body.redirect_uris).toEqual(["http://localhost:33418/callback"]);
    expect(body.token_endpoint_auth_method).toBe("none");
    expect(body.client_secret).toBeUndefined();
    expect(body.scope).toBe("vantage.read vantage.draft");
  });

  itDb("drops scopes this server does not issue", async () => {
    const res = await register({
      client_name: "Other",
      redirect_uris: ["http://localhost:1/cb"],
      scope: "vantage.read evil.admin",
    });
    const body = (await res.json()) as { scope: string };
    expect(body.scope).toBe("vantage.read");
  });

  itDb("rejects a javascript: redirect with invalid_redirect_uri", async () => {
    const res = await register({
      client_name: "Bad",
      redirect_uris: ["javascript:alert(1)"],
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("invalid_redirect_uri");
  });

  itDb("rejects a non-JSON body with invalid_client_metadata", async () => {
    const { POST } = await import("@/app/oauth/register/route");
    const res = await POST(
      new Request("http://localhost:3000/oauth/register", {
        method: "POST",
        headers: { "cf-connecting-ip": nextIp() },
        body: "not json",
      }),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      "invalid_client_metadata",
    );
  });

  itDb("rate-limits to 3 registrations per minute per IP", async () => {
    const ip = nextIp();
    const body = { client_name: "Flood", redirect_uris: ["http://localhost:9/cb"] };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await register(body, ip)).status);

    expect(statuses.slice(0, 3)).toEqual([201, 201, 201]);
    expect(statuses[3]).toBe(429);
  });

  itDb("is not routable while registration is disabled", async () => {
    delete process.env.AGENT_REGISTRATION_ENABLED;
    const res = await register({ redirect_uris: ["http://localhost:2/cb"] });
    expect(res.status).toBe(404);
  });
});
