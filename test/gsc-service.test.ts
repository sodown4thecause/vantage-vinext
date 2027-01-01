import { beforeEach, describe, expect, it } from "vitest";

import {
  GSC_API_BASE,
  GSC_SCOPE,
  GSC_TOKEN_ENDPOINT,
} from "@/lib/integrations/google-search-console/config";
import {
  memoryGscConnectionStore,
  resetMemoryGscConnections,
} from "@/lib/integrations/google-search-console/connections";
import { decryptSecret } from "@/lib/integrations/google-search-console/crypto";
import {
  GscInvalidInputError,
  GscNotConnectedError,
  GscReauthRequiredError,
  GscSiteNotFoundError,
  GscSiteRequiredError,
  GscUnverifiedSiteError,
} from "@/lib/integrations/google-search-console/errors";
import {
  createGscService,
  type GscServiceDeps,
} from "@/lib/integrations/google-search-console/service";

const KEY = Buffer.alloc(32, 3).toString("base64");
const ENV = {
  GOOGLE_OAUTH_CLIENT_ID: "client-id",
  GOOGLE_OAUTH_CLIENT_SECRET: "client-secret",
  GSC_TOKEN_ENCRYPTION_KEY: KEY,
};
const REFRESH_AAD = "vantage:gsc:refresh-token:v1";
const NOW = new Date("2026-12-29T08:00:00.000Z");
const SITE_A = "https://example.com/";
const SITE_B = "sc-domain:example.org";

type FetchCall = { url: string; init?: RequestInit };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch(options: {
  token?: 'ok' | "rotate" | "invalid_grant";
  sites?: Array<{ siteUrl: string; permissionLevel: string }>;
  rows?: Array<Record<string, unknown>>;
}) {
  const calls: FetchCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === GSC_TOKEN_ENDPOINT) {
      if (options.token === "invalid_grant") {
        return jsonResponse(400, { error: "invalid_grant" });
      }
      return jsonResponse(200, {
        access_token: "access-token-1",
        refresh_token:
          options.token === "rotate" ? "refresh-rotated" : undefined,
        expires_in: 3600,
        scope: GSC_SCOPE,
        token_type: "Bearer",
      });
    }
    if (url === `${GSC_API_BASE}/sites`) {
      return jsonResponse(200, { siteEntry: options.sites ?? [] });
    }
    if (url.includes("/searchAnalytics/query")) {
      return jsonResponse(200, { rows: options.rows ?? [] });
    }
    return jsonResponse(404, { error: { message: "unexpected url" } });
  };
  return { calls, fetchImpl };
}

function serviceWith(fetchImpl: typeof fetch, extra: Partial<GscServiceDeps> = {}) {
  return createGscService({
    store: memoryGscConnectionStore,
    env: ENV,
    now: () => NOW,
    fetchImpl,
    ...extra,
  });
}

async function seedConnection(
  service = serviceWith(stubFetch({}).fetchImpl),
  options: { selectedSiteUrl?: string | null } = {},
) {
  await service.saveConnection({
    workspaceId: "ws",
    userId: "user-1",
    refreshToken: "refresh-1",
    scopes: [GSC_SCOPE],
  });
  if (options.selectedSiteUrl) {
    await memoryGscConnectionStore.selectSite(
      "ws",
      "user-1",
      options.selectedSiteUrl,
      NOW,
    );
  }
}

it("treats an unreadable Google answer as a failure, not as no data", async () => {
  const { listGscSites, queryGscSearchAnalytics } = await import("@/lib/integrations/google-search-console/api");
  const broken = (async () => new Response("<html>", { status: 200 })) as typeof fetch;
  const empty = (async () => jsonResponse(200, {})) as typeof fetch;
  const query = { accessToken: "t", siteUrl: "sc-domain:a.dev", startDate: "2026-12-01", endDate: "2026-12-28", dimensions: ["page"] };
  await expect(listGscSites("t", broken)).rejects.toThrow("unreadable");
  await expect(queryGscSearchAnalytics({ ...query, fetchImpl: broken })).rejects.toThrow("unreadable");
  expect(await listGscSites("t", empty)).toEqual([]);
  expect(await queryGscSearchAnalytics({ ...query, fetchImpl: empty })).toEqual([]);
});

beforeEach(() => {
  resetMemoryGscConnections();
});

describe("GSC connection storage", () => {
  it("encrypts the refresh token at rest and keeps a tenant/user key", async () => {
    const service = serviceWith(stubFetch({}).fetchImpl);
    await service.saveConnection({
      workspaceId: "ws-1",
      userId: "user-1",
      refreshToken: "refresh-secret",
      scopes: [GSC_SCOPE],
    });

    const row = await memoryGscConnectionStore.get("ws-1", "user-1");
    expect(row).not.toBeNull();
    expect(row?.encryptedRefreshToken).not.toContain("refresh-secret");
    expect(
      await decryptSecret(row!.encryptedRefreshToken, KEY, REFRESH_AAD),
    ).toBe("refresh-secret");
    expect(row?.selectedSiteUrl).toBeNull();
    expect(row?.scopes).toEqual([GSC_SCOPE]);
    expect(row?.connectedAt.toISOString()).toBe(NOW.toISOString());

    expect(await memoryGscConnectionStore.get("ws-2", "user-1")).toBeNull();
    expect(await memoryGscConnectionStore.get("ws-1", "user-2")).toBeNull();

    const summary = await service.getSummary("ws-1", "user-1");
    expect(summary).toEqual({
      connected: true,
      selectedSiteUrl: null,
      scopes: [GSC_SCOPE],
      connectedAt: NOW.toISOString(),
    });
    expect(JSON.stringify(summary)).not.toContain("refresh-secret");
  });

  it("reports disconnected without calling Google", async () => {
    const { calls, fetchImpl } = stubFetch({});
    const service = serviceWith(fetchImpl);
    expect(await service.listProperties("ws", "user-1")).toEqual({
      connected: false,
      selectedSiteUrl: null,
      properties: [],
    });
    expect(calls).toEqual([]);
    expect(await service.getSummary("ws", "user-1")).toEqual({
      connected: false,
      selectedSiteUrl: null,
      scopes: [],
      connectedAt: null,
    });
  });
});

describe("GSC properties", () => {
  it("refreshes the token and calls GET /webmasters/v3/sites", async () => {
    const { calls, fetchImpl } = stubFetch({
      sites: [
        { siteUrl: SITE_B, permissionLevel: "siteOwner" },
        { siteUrl: SITE_A, permissionLevel: "siteFullUser" },
      ],
    });
    const service = serviceWith(fetchImpl);
    await seedConnection(service);

    const result = await service.listProperties("ws", "user-1");
    expect(result).toEqual({
      connected: true,
      selectedSiteUrl: null,
      properties: [
        { siteUrl: SITE_A, permissionLevel: "siteFullUser" },
        { siteUrl: SITE_B, permissionLevel: "siteOwner" },
      ],
    });

    expect(calls[0]?.url).toBe(GSC_TOKEN_ENDPOINT);
    const tokenBody = new URLSearchParams(String(calls[0]?.init?.body));
    expect(tokenBody.get("grant_type")).toBe("refresh_token");
    expect(tokenBody.get("refresh_token")).toBe("refresh-1");
    expect(tokenBody.get("client_id")).toBe("client-id");
    expect(tokenBody.get("client_secret")).toBe("client-secret");

    expect(calls[1]?.url).toBe(`${GSC_API_BASE}/sites`);
    expect(calls[1]?.init?.method).toBe("GET");
    expect(
      new Headers(calls[1]?.init?.headers).get("authorization"),
    ).toBe("Bearer access-token-1");
  });

  it("stores a rotated refresh token from Google", async () => {
    const { fetchImpl } = stubFetch({ token: "rotate", sites: [] });
    const service = serviceWith(fetchImpl);
    await seedConnection(service);

    await service.listProperties("ws", "user-1");
    const row = await memoryGscConnectionStore.get("ws", "user-1");
    expect(
      await decryptSecret(row!.encryptedRefreshToken, KEY, REFRESH_AAD),
    ).toBe("refresh-rotated");
  });

  it("maps invalid_grant to reauth_required", async () => {
    const { fetchImpl } = stubFetch({ token: "invalid_grant" });
    const service = serviceWith(fetchImpl);
    await seedConnection(service);

    await expect(service.listProperties("ws", "user-1")).rejects.toBeInstanceOf(
      GscReauthRequiredError,
    );
  });

  it("selects a verified property and rejects unknown or unverified ones", async () => {
    const { fetchImpl } = stubFetch({
      sites: [
        { siteUrl: SITE_A, permissionLevel: "siteOwner" },
        { siteUrl: "https://unverified.example/", permissionLevel: "siteUnverifiedUser" },
      ],
    });
    const service = serviceWith(fetchImpl);
    await seedConnection(service);

    await expect(
      service.selectSite("ws", "user-1", "https://other.example/"),
    ).rejects.toBeInstanceOf(GscSiteNotFoundError);
    await expect(
      service.selectSite("ws", "user-1", "https://unverified.example/"),
    ).rejects.toBeInstanceOf(GscUnverifiedSiteError);

    const selected = await service.selectSite("ws", "user-1", SITE_A);
    expect(selected).toEqual({
      connected: true,
      selectedSiteUrl: SITE_A,
      permissionLevel: "siteOwner",
    });
    const row = await memoryGscConnectionStore.get("ws", "user-1");
    expect(row?.selectedSiteUrl).toBe(SITE_A);
    expect((await service.getSummary("ws", "user-1")).selectedSiteUrl).toBe(SITE_A);
  });

  it("requires a connection before selecting a property", async () => {
    const service = serviceWith(stubFetch({}).fetchImpl);
    await expect(
      service.selectSite("ws", "user-1", SITE_A),
    ).rejects.toBeInstanceOf(GscNotConnectedError);
  });
});

describe("GSC search analytics", () => {
  const rows = [
    { keys: ["vantage"], clicks: 12, impressions: 400, ctr: 0.03, position: 4.2 },
  ];

  it("defaults to the selected property and posts to searchAnalytics/query", async () => {
    const { calls, fetchImpl } = stubFetch({ rows });
    const service = serviceWith(fetchImpl);
    await seedConnection(service, { selectedSiteUrl: SITE_A });

    const result = await service.performance("ws", "user-1", {
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      dimensions: ["query", "page"],
    });
    expect(result).toEqual({
      siteUrl: SITE_A,
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      dimensions: ["query", "page"],
      rowCount: 1,
      rows,
    });

    const queryCall = calls.find((call) => call.url.includes("/searchAnalytics/query"));
    expect(queryCall?.url).toBe(
      `${GSC_API_BASE}/sites/${encodeURIComponent(SITE_A)}/searchAnalytics/query`,
    );
    expect(queryCall?.init?.method).toBe("POST");
    expect(
      new Headers(queryCall?.init?.headers).get("authorization"),
    ).toBe("Bearer access-token-1");
    expect(JSON.parse(String(queryCall?.init?.body))).toEqual({
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      dimensions: ["query", "page"],
      rowLimit: 1000,
    });
    expect(calls.some((call) => call.url === `${GSC_API_BASE}/sites`)).toBe(false);
  });

  it("checks an explicit siteUrl against the account's properties first", async () => {
    const { calls, fetchImpl } = stubFetch({
      sites: [{ siteUrl: SITE_B, permissionLevel: "siteOwner" }],
      rows,
    });
    const service = serviceWith(fetchImpl);
    await seedConnection(service, { selectedSiteUrl: SITE_A });

    await service.performance("ws", "user-1", {
      siteUrl: SITE_B,
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      dimensions: ["date"],
    });
    expect(calls.map((call) => call.url)).toEqual([
      GSC_TOKEN_ENDPOINT,
      `${GSC_API_BASE}/sites`,
      GSC_TOKEN_ENDPOINT,
      `${GSC_API_BASE}/sites/${encodeURIComponent(SITE_B)}/searchAnalytics/query`,
    ]);

    await expect(
      service.performance("ws", "user-1", {
        siteUrl: "https://not-mine.example/",
        startDate: "2026-12-01",
        endDate: "2026-12-07",
      }),
    ).rejects.toBeInstanceOf(GscSiteNotFoundError);
  });

  it("validates dates, dimensions and the selected site", async () => {
    const service = serviceWith(stubFetch({ rows }).fetchImpl);
    await expect(
      service.performance("ws", "user-1", {
        startDate: "2026-12-01",
        endDate: "2026-12-07",
      }),
    ).rejects.toBeInstanceOf(GscNotConnectedError);

    await seedConnection(service);
    await expect(
      service.performance("ws", "user-1", {
        startDate: "2026-12-01",
        endDate: "2026-12-07",
      }),
    ).rejects.toBeInstanceOf(GscSiteRequiredError);

    await seedConnection(service, { selectedSiteUrl: SITE_A });
    for (const input of [
      { startDate: "2026-02-30", endDate: "2026-03-01" },
      { startDate: "2026-12-08", endDate: "2026-12-07" },
      { startDate: "2026-12-01", endDate: "2026-12-07", dimensions: ["nope"] },
      { startDate: "2026-12-01", endDate: "2026-12-07", dimensions: [] },
      {
        startDate: "2026-12-01",
        endDate: "2026-12-07",
        dimensions: ["query", "page", "country", "device", "date"],
      },
    ]) {
      await expect(
        service.performance("ws", "user-1", input),
      ).rejects.toBeInstanceOf(GscInvalidInputError);
    }
  });

  it("throws when Google returns an API error", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url === GSC_TOKEN_ENDPOINT) {
        return jsonResponse(200, {
          access_token: "access-token-1",
          expires_in: 3600,
          scope: GSC_SCOPE,
        });
      }
      return jsonResponse(403, {
        error: { message: "User does not have sufficient permission", status: "PERMISSION_DENIED" },
      });
    };
    const service = serviceWith(fetchImpl);
    await seedConnection(service, { selectedSiteUrl: SITE_A });
    await expect(
      service.performance("ws", "user-1", {
        startDate: "2026-12-01",
        endDate: "2026-12-07",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED", status: 403 });
  });

  it("reconnect error when stored ciphertext cannot be decrypted", async () => {
    const service = serviceWith(stubFetch({}).fetchImpl);
    await seedConnection(service);
    const row = await memoryGscConnectionStore.get("ws", "user-1");
    await memoryGscConnectionStore.upsert({
      ...row!,
      encryptedRefreshToken: "v1.bad.value",
    });
    await expect(service.listProperties("ws", "user-1")).rejects.toBeInstanceOf(
      GscReauthRequiredError,
    );
  });
});
