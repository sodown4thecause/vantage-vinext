import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GSC_API_BASE,
  GSC_OAUTH_STATE_COOKIE,
  GSC_SCOPE,
  GSC_TOKEN_ENDPOINT,
} from "@/lib/integrations/google-search-console/config";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";
const KEY = Buffer.alloc(32, 5).toString("base64");
const REFRESH_AAD = "vantage:gsc:refresh-token:v1";
const SITE_A = "https://example.com/";
const SITE_B = "sc-domain:example.org";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  process.env.GOOGLE_OAUTH_CLIENT_ID = "test-client-id";
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-client-secret";
  process.env.GSC_TOKEN_ENCRYPTION_KEY = KEY;
  delete process.env.GSC_OAUTH_REDIRECT_URI;
  vi.resetModules();
  const { resetMemoryGscConnections } = await import(
    "@/lib/integrations/google-search-console/connections"
  );
  resetMemoryGscConnections();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function startConnect() {
  const { GET } = await import(
    "@/app/api/integrations/google-search-console/connect/route"
  );
  const response = await GET(
    new Request(
      `https://vantage.test/api/integrations/google-search-console/connect?workspaceId=${DEV_WORKSPACE_ID}`,
    ),
  );
  const location = new URL(response.headers.get("location") ?? "");
  const cookie = response.headers.get("set-cookie") ?? "";
  return { response, location, cookie };
}

describe("GET /api/integrations/google-search-console/connect", () => {
  it("redirects to Google with offline read-only access, PKCE and an encrypted state cookie", async () => {
    const { response, location, cookie } = await startConnect();
    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(location.searchParams.get("client_id")).toBe("test-client-id");
    expect(location.searchParams.get("redirect_uri")).toBe(
      "https://vantage.test/api/integrations/google-search-console/callback",
    );
    expect(location.searchParams.get("response_type")).toBe("code");
    expect(location.searchParams.get("scope")).toBe(GSC_SCOPE);
    expect(location.searchParams.get("access_type")).toBe("offline");
    expect(location.searchParams.get("prompt")).toBe("consent");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("code_challenge")).toBeTruthy();
    expect(location.searchParams.get("state")).toMatch(/^gscs_/);

    expect(cookie).toContain(`${GSC_OAUTH_STATE_COOKIE}=`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/api/integrations/google-search-console");
    expect(cookie).toContain("Secure");
    expect(cookie).not.toContain(encodeURIComponent(location.searchParams.get("state") ?? "missing"));
  });

  it("rejects invalid or unauthorized workspaces before redirecting", async () => {
    const { GET } = await import(
      "@/app/api/integrations/google-search-console/connect/route"
    );
    const invalid = await GET(
      new Request(
        "https://vantage.test/api/integrations/google-search-console/connect?workspaceId=nope",
      ),
    );
    expect(invalid.status).toBe(400);
    const forbidden = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/connect?workspaceId=${OTHER_WORKSPACE_ID}`,
      ),
    );
    expect(forbidden.status).toBe(403);
  });

  it("fails closed with 503 when OAuth credentials are not configured", async () => {
    delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    const { GET } = await import(
      "@/app/api/integrations/google-search-console/connect/route"
    );
    const response = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/connect?workspaceId=${DEV_WORKSPACE_ID}`,
      ),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "gsc_not_configured" });
  });
});

describe("GET /api/integrations/google-search-console/callback", () => {
  it("exchanges the code, encrypts the refresh token and stores the connection", async () => {
    const { location, cookie } = await startConnect();
    const state = location.searchParams.get("state") ?? "";
    const cookiePair = cookie.split(";")[0];

    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        fetchCalls.push({ url: String(input), init });
        if (String(input) === GSC_TOKEN_ENDPOINT) {
          return jsonResponse(200, {
            access_token: "access-1",
            refresh_token: "refresh-secret",
            expires_in: 3600,
            scope: GSC_SCOPE,
            token_type: "Bearer",
          });
        }
        return jsonResponse(404, {});
      }),
    );

    const { GET } = await import(
      "@/app/api/integrations/google-search-console/callback/route"
    );
    const response = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/callback?code=code-123&state=${encodeURIComponent(state)}`,
        { headers: { cookie: cookiePair } },
      ),
    );
    expect(response.status).toBe(302);
    const redirect = new URL(response.headers.get("location") ?? "", "https://vantage.test");
    expect(redirect.pathname).toBe("/workspace/seo/google-search-console");
    expect(redirect.searchParams.get("workspaceId")).toBe(DEV_WORKSPACE_ID);
    expect(redirect.searchParams.get("connected")).toBe("1");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");

    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.url).toBe(GSC_TOKEN_ENDPOINT);
    const tokenBody = new URLSearchParams(String(fetchCalls[0]?.init?.body));
    expect(tokenBody.get("grant_type")).toBe("authorization_code");
    expect(tokenBody.get("code")).toBe("code-123");
    expect(tokenBody.get("redirect_uri")).toBe(
      "https://vantage.test/api/integrations/google-search-console/callback",
    );
    expect(tokenBody.get("client_id")).toBe("test-client-id");
    expect(tokenBody.get("client_secret")).toBe("test-client-secret");
    expect(tokenBody.get("code_verifier")).toBeTruthy();

    const { memoryGscConnectionStore } = await import(
      "@/lib/integrations/google-search-console/connections"
    );
    const row = await memoryGscConnectionStore.get(DEV_WORKSPACE_ID, "dev-user");
    expect(row).not.toBeNull();
    expect(row?.selectedSiteUrl).toBeNull();
    expect(row?.scopes).toEqual([GSC_SCOPE]);
    expect(row?.encryptedRefreshToken).not.toContain("refresh-secret");
    const { decryptSecret } = await import(
      "@/lib/integrations/google-search-console/crypto"
    );
    expect(
      await decryptSecret(row!.encryptedRefreshToken, KEY, REFRESH_AAD),
    ).toBe("refresh-secret");
  });

  it("rejects a missing cookie, wrong state and user-cancelled consent", async () => {
    const { GET } = await import(
      "@/app/api/integrations/google-search-console/callback/route"
    );
    const missingCookie = await GET(
      new Request(
        "https://vantage.test/api/integrations/google-search-console/callback?code=c&state=s",
      ),
    );
    expect(missingCookie.status).toBe(302);
    expect(missingCookie.headers.get("location")).toContain("gsc_error=invalid_state");

    const { location, cookie } = await startConnect();
    const cookiePair = cookie.split(";")[0];
    const wrongState = await GET(
      new Request(
        "https://vantage.test/api/integrations/google-search-console/callback?code=c&state=wrong",
        { headers: { cookie: cookiePair } },
      ),
    );
    expect(wrongState.status).toBe(302);
    expect(wrongState.headers.get("location")).toContain("gsc_error=invalid_state");
    // Someone else's callback must not end this browser's own connection.
    expect(wrongState.headers.get("set-cookie")).toBeNull();
    const forged = await GET(
      new Request(
        "https://vantage.test/api/integrations/google-search-console/callback?error=access_denied",
        { headers: { cookie: cookiePair } },
      ),
    );
    expect(forged.headers.get("location")).toContain("gsc_error=invalid_state");
    expect(forged.headers.get("set-cookie")).toBeNull();

    const denied = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/callback?error=access_denied&state=${location.searchParams.get("state")}`,
        { headers: { cookie: cookiePair } },
      ),
    );
    expect(denied.status).toBe(302);
    expect(denied.headers.get("location")).toContain("gsc_error=access_denied");
    expect(denied.headers.get("set-cookie")).toContain("Max-Age=0");

    const { memoryGscConnectionStore } = await import(
      "@/lib/integrations/google-search-console/connections"
    );
    expect(
      await memoryGscConnectionStore.get(DEV_WORKSPACE_ID, "dev-user"),
    ).toBeNull();
  });

  it("fails cleanly when Google omits a refresh token", async () => {
    const { location, cookie } = await startConnect();
    const state = location.searchParams.get("state") ?? "";
    const cookiePair = cookie.split(";")[0];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(200, {
          access_token: "access-1",
          expires_in: 3600,
          scope: GSC_SCOPE,
        }),
      ),
    );
    const { GET } = await import(
      "@/app/api/integrations/google-search-console/callback/route"
    );
    const response = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/callback?code=c&state=${encodeURIComponent(state)}`,
        { headers: { cookie: cookiePair } },
      ),
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain(
      "gsc_error=missing_refresh_token",
    );
  });
});

describe("/api/integrations/google-search-console/sites", () => {
  async function seedConnection() {
    const { getGscService } = await import(
      "@/lib/integrations/google-search-console/service"
    );
    await getGscService().saveConnection({
      workspaceId: DEV_WORKSPACE_ID,
      userId: "dev-user",
      refreshToken: "refresh-secret",
      scopes: [GSC_SCOPE],
    });
  }

  function stubGoogle(options: { invalidGrant?: boolean } = {}) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === GSC_TOKEN_ENDPOINT) {
          if (options.invalidGrant) {
            return jsonResponse(400, { error: "invalid_grant" });
          }
          return jsonResponse(200, {
            access_token: "access-1",
            expires_in: 3600,
            scope: GSC_SCOPE,
          });
        }
        if (url === `${GSC_API_BASE}/sites`) {
          return jsonResponse(200, {
            siteEntry: [
              { siteUrl: SITE_B, permissionLevel: "siteOwner" },
              { siteUrl: SITE_A, permissionLevel: "siteFullUser" },
            ],
          });
        }
        return jsonResponse(404, {});
      }),
    );
  }

  it("validates the workspace and reports disconnected without calling Google", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { GET } = await import(
      "@/app/api/integrations/google-search-console/sites/route"
    );
    const invalid = await GET(
      new Request("https://vantage.test/api/integrations/google-search-console/sites"),
    );
    expect(invalid.status).toBe(400);
    const forbidden = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/sites?workspaceId=${OTHER_WORKSPACE_ID}`,
      ),
    );
    expect(forbidden.status).toBe(403);

    const response = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/sites?workspaceId=${DEV_WORKSPACE_ID}`,
      ),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      connected: false,
      selectedSiteUrl: null,
      properties: [],
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("lists Google properties and stores the selected property", async () => {
    await seedConnection();
    stubGoogle();
    const { GET, POST } = await import(
      "@/app/api/integrations/google-search-console/sites/route"
    );
    const listResponse = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/sites?workspaceId=${DEV_WORKSPACE_ID}`,
      ),
    );
    expect(listResponse.status).toBe(200);
    const listed = (await listResponse.json()) as {
      connected: boolean;
      selectedSiteUrl: string | null;
      properties: Array<{ siteUrl: string; permissionLevel: string }>;
    };
    expect(listed).toEqual({
      connected: true,
      selectedSiteUrl: null,
      properties: [
        { siteUrl: SITE_A, permissionLevel: "siteFullUser" },
        { siteUrl: SITE_B, permissionLevel: "siteOwner" },
      ],
    });

    const post = (body: unknown) =>
      POST(
        new Request(
          "https://vantage.test/api/integrations/google-search-console/sites",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
        ),
      );

    expect((await post({ workspaceId: DEV_WORKSPACE_ID, siteUrl: "" })).status).toBe(400);
    expect(
      (
        await post({
          workspaceId: OTHER_WORKSPACE_ID,
          siteUrl: SITE_A,
        })
      ).status,
    ).toBe(403);

    const unknown = await post({
      workspaceId: DEV_WORKSPACE_ID,
      siteUrl: "https://other.example/",
    });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ error: "site_not_found" });

    const saved = await post({ workspaceId: DEV_WORKSPACE_ID, siteUrl: SITE_B });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      connected: true,
      selectedSiteUrl: SITE_B,
      permissionLevel: "siteOwner",
    });

    const after = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/sites?workspaceId=${DEV_WORKSPACE_ID}`,
      ),
    );
    expect((await after.json()) as { selectedSiteUrl: string }).toMatchObject({
      selectedSiteUrl: SITE_B,
    });
  });

  it("returns reauth_required when Google rejects the stored grant", async () => {
    await seedConnection();
    stubGoogle({ invalidGrant: true });
    const { GET, POST } = await import(
      "@/app/api/integrations/google-search-console/sites/route"
    );
    const listed = await GET(
      new Request(
        `https://vantage.test/api/integrations/google-search-console/sites?workspaceId=${DEV_WORKSPACE_ID}`,
      ),
    );
    expect(listed.status).toBe(409);
    expect(await listed.json()).toMatchObject({ error: "reauth_required" });

    const selected = await POST(
      new Request(
        "https://vantage.test/api/integrations/google-search-console/sites",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            workspaceId: DEV_WORKSPACE_ID,
            siteUrl: SITE_A,
          }),
        },
      ),
    );
    expect(selected.status).toBe(409);
    expect(await selected.json()).toMatchObject({ error: "reauth_required" });
  });
});
