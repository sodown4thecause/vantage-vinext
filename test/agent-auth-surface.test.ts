import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIG_ENV = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  process.env = { ...ORIG_ENV };
});

afterEach(() => {
  process.env = { ...ORIG_ENV };
});

describe("Agent auth discovery surfaces (Slice 9: /auth.md + RFC 9728 + RFC 8414)", () => {
  it("fails closed with 404 when AGENT_REGISTRATION_ENABLED is not 'true'", async () => {
    delete process.env.AGENT_REGISTRATION_ENABLED;
    const { GET: getAuthMd } = await import("@/app/auth.md/route");
    const { GET: getPrm } = await import(
      "@/app/.well-known/oauth-protected-resource/route"
    );
    const { GET: getAs } = await import(
      "@/app/.well-known/oauth-authorization-server/route"
    );

    expect((await getAuthMd()).status).toBe(404);
    expect((await getPrm()).status).toBe(404);
    expect((await getAs()).status).toBe(404);
  });

  it("fails closed with 404 in production even if AGENT_REGISTRATION_ENABLED is 'true'", async () => {
    process.env.AGENT_REGISTRATION_ENABLED = "true";
    process.env.VANTAGE_DEPLOY_ENV = "production";
    const { GET: getAuthMd } = await import("@/app/auth.md/route");
    expect((await getAuthMd()).status).toBe(404);
  });

  it("returns 200 text/markdown for /auth.md when enabled on staging/dev", async () => {
    process.env.AGENT_REGISTRATION_ENABLED = "true";
    process.env.VANTAGE_DEPLOY_ENV = "staging";
    process.env.AGENT_REGISTRATION_ORIGIN = "https://staging.contextfor.dev/";

    const { GET: getAuthMd } = await import("@/app/auth.md/route");
    const res = await getAuthMd();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    const text = await res.text();
    expect(text).toContain("# auth.md — Vantage");
    expect(text).toContain("https://staging.contextfor.dev/api/mcp");
    expect(text).toContain("vantage.read");
    expect(text).toContain("vantage.draft");
    // Human-first: an agent signs a person in with an email code. There is no
    // anonymous identity, no claim token, and no trial workspace.
    expect(text).toContain("email code");
    expect(text).not.toMatch(/anonymous/i);
    expect(text).not.toMatch(/claim_token/);
  });

  it("returns RFC 9728 and RFC 8414 metadata with matching issuer/resource", async () => {
    process.env.AGENT_REGISTRATION_ENABLED = "true";
    process.env.VANTAGE_DEPLOY_ENV = "staging";
    process.env.AGENT_REGISTRATION_ORIGIN = "https://staging.contextfor.dev";

    const { GET: getPrm } = await import(
      "@/app/.well-known/oauth-protected-resource/route"
    );
    const { GET: getAs } = await import(
      "@/app/.well-known/oauth-authorization-server/route"
    );

    const prmRes = await getPrm();
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
      scopes_supported: string[];
    };
    expect(prm.resource).toBe("https://staging.contextfor.dev/");
    expect(prm.authorization_servers).toEqual(["https://staging.contextfor.dev"]);
    expect(prm.scopes_supported).toEqual(["vantage.read", "vantage.draft", "vantage.search_console"]);

    const asRes = await getAs();
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      issuer: string;
      token_endpoint: string;
      grant_types_supported: string[];
      agent_auth?: unknown;
    };
    expect(asMeta.issuer).toBe("https://staging.contextfor.dev");
    expect(asMeta.token_endpoint).toBe("https://staging.contextfor.dev/oauth/token");
    // No agent-registration protocol: the only way to a token is a human
    // signing in and consenting.
    expect(asMeta.agent_auth).toBeUndefined();
    expect(asMeta.grant_types_supported).toEqual([
      "authorization_code",
      "refresh_token",
    ]);
  });
});
