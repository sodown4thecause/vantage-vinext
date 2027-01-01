import {
  exchangeGscAuthorizationCode,
  listGscSites,
  queryGscSearchAnalytics,
  refreshGscAccessToken,
  GSC_PERFORMANCE_DIMENSIONS,
  type GoogleFetch,
  type GscPerformanceDimension,
  type GscPerformanceRow,
  type GscSite,
} from "./api";
import {
  gscClientCredentials,
  gscTokenEncryptionKey,
  type GscEnv,
} from "./config";
import {
  getGscConnectionStore,
  type GscConnectionRecord,
  type GscConnectionStore,
} from "./connections";
import { decryptSecret, encryptSecret } from "./crypto";
import {
  GscInvalidInputError,
  GscNotConnectedError,
  GscReauthRequiredError,
  GscSiteNotFoundError,
  GscSiteRequiredError,
  GscUnverifiedSiteError,
} from "./errors";

const REFRESH_TOKEN_AAD = "vantage:gsc:refresh-token:v1";

export type GscConnectionSummary = {
  connected: boolean;
  selectedSiteUrl: string | null;
  scopes: string[];
  connectedAt: string | null;
};

export type GscPropertiesResult =
  | {
      connected: false;
      selectedSiteUrl: null;
      properties: [];
    }
  | {
      connected: true;
      selectedSiteUrl: string | null;
      properties: GscSite[];
    };

export type GscPerformanceInput = {
  siteUrl?: string;
  startDate: string;
  endDate: string;
  dimensions?: readonly string[];
};

export type GscPerformanceResult = {
  siteUrl: string;
  startDate: string;
  endDate: string;
  dimensions: GscPerformanceDimension[];
  rowCount: number;
  rows: GscPerformanceRow[];
};

export type GscService = {
  getSummary(workspaceId: string, userId: string): Promise<GscConnectionSummary>;
  saveConnection(input: {
    workspaceId: string;
    userId: string;
    refreshToken: string;
    scopes: readonly string[];
  }): Promise<void>;
  listProperties(workspaceId: string, userId: string): Promise<GscPropertiesResult>;
  selectSite(
    workspaceId: string,
    userId: string,
    siteUrl: string,
  ): Promise<{ connected: true; selectedSiteUrl: string; permissionLevel: string }>;
  performance(
    workspaceId: string,
    userId: string,
    input: GscPerformanceInput,
    options?: { rowLimit?: number },
  ): Promise<GscPerformanceResult>;
};

export type GscServiceDeps = {
  store?: GscConnectionStore;
  fetchImpl?: GoogleFetch;
  env?: GscEnv;
  now?: () => Date;
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isValidGscDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export function normalizeGscPerformanceInput(input: GscPerformanceInput): {
  siteUrl: string | null;
  startDate: string;
  endDate: string;
  dimensions: GscPerformanceDimension[];
} {
  const startDate = typeof input.startDate === "string" ? input.startDate.trim() : "";
  const endDate = typeof input.endDate === "string" ? input.endDate.trim() : "";
  if (!isValidGscDate(startDate)) {
    throw new GscInvalidInputError("startDate must be a valid YYYY-MM-DD date.");
  }
  if (!isValidGscDate(endDate)) {
    throw new GscInvalidInputError("endDate must be a valid YYYY-MM-DD date.");
  }
  if (startDate > endDate) {
    throw new GscInvalidInputError("startDate must be on or before endDate.");
  }

  const rawDimensions = input.dimensions ?? ["query"];
  if (!Array.isArray(rawDimensions) || rawDimensions.length === 0) {
    throw new GscInvalidInputError("dimensions must contain at least one dimension.");
  }
  const dimensions: GscPerformanceDimension[] = [];
  for (const raw of rawDimensions) {
    if (
      typeof raw !== "string" ||
      !(GSC_PERFORMANCE_DIMENSIONS as readonly string[]).includes(raw)
    ) {
      throw new GscInvalidInputError(
        `Unsupported dimension. Allowed: ${GSC_PERFORMANCE_DIMENSIONS.join(", ")}.`,
      );
    }
    const dimension = raw as GscPerformanceDimension;
    if (!dimensions.includes(dimension)) dimensions.push(dimension);
  }
  if (dimensions.length > 4) {
    throw new GscInvalidInputError("At most four dimensions are supported.");
  }

  const siteUrl =
    typeof input.siteUrl === "string" && input.siteUrl.trim()
      ? input.siteUrl.trim()
      : null;
  return { siteUrl, startDate, endDate, dimensions };
}

export function createGscService(deps: GscServiceDeps = {}): GscService {
  const store = deps.store ?? getGscConnectionStore();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => new Date());

  async function accessTokenFor(connection: GscConnectionRecord): Promise<string> {
    const key = gscTokenEncryptionKey(env);
    const credentials = gscClientCredentials(env);
    let refreshToken: string;
    try {
      refreshToken = await decryptSecret(
        connection.encryptedRefreshToken,
        key,
        REFRESH_TOKEN_AAD,
      );
    } catch {
      throw new GscReauthRequiredError();
    }
    const refreshed = await refreshGscAccessToken({
      refreshToken,
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
      fetchImpl,
    });
    if (refreshed.refreshToken && refreshed.refreshToken !== refreshToken) {
      await store.updateRefreshToken(
        connection.workspaceId,
        connection.userId,
        await encryptSecret(refreshed.refreshToken, key, REFRESH_TOKEN_AAD),
        refreshed.scopes.length > 0 ? refreshed.scopes : connection.scopes,
        now(),
      );
    }
    return refreshed.accessToken;
  }

  async function loadConnection(
    workspaceId: string,
    userId: string,
  ): Promise<GscConnectionRecord> {
    const connection = await store.get(workspaceId, userId);
    if (!connection) throw new GscNotConnectedError();
    return connection;
  }

  async function sitesFor(connection: GscConnectionRecord): Promise<GscSite[]> {
    const accessToken = await accessTokenFor(connection);
    return listGscSites(accessToken, fetchImpl);
  }

  return {
    async getSummary(workspaceId, userId) {
      const connection = await store.get(workspaceId, userId);
      if (!connection) {
        return {
          connected: false,
          selectedSiteUrl: null,
          scopes: [],
          connectedAt: null,
        };
      }
      return {
        connected: true,
        selectedSiteUrl: connection.selectedSiteUrl,
        scopes: connection.scopes,
        connectedAt: connection.connectedAt.toISOString(),
      };
    },

    async saveConnection(input) {
      const key = gscTokenEncryptionKey(env);
      const encryptedRefreshToken = await encryptSecret(
        input.refreshToken,
        key,
        REFRESH_TOKEN_AAD,
      );
      const timestamp = now();
      await store.upsert({
        workspaceId: input.workspaceId,
        userId: input.userId,
        encryptedRefreshToken,
        selectedSiteUrl: null,
        scopes: [...input.scopes],
        connectedAt: timestamp,
        updatedAt: timestamp,
      });
    },

    async listProperties(workspaceId, userId) {
      const connection = await store.get(workspaceId, userId);
      if (!connection) {
        return { connected: false, selectedSiteUrl: null, properties: [] };
      }
      const properties = await sitesFor(connection);
      return {
        connected: true,
        selectedSiteUrl: connection.selectedSiteUrl,
        properties,
      };
    },

    async selectSite(workspaceId, userId, siteUrl) {
      const connection = await loadConnection(workspaceId, userId);
      const properties = await sitesFor(connection);
      const match = properties.find((site) => site.siteUrl === siteUrl);
      if (!match) throw new GscSiteNotFoundError(siteUrl);
      if (match.permissionLevel === "siteUnverifiedUser") {
        throw new GscUnverifiedSiteError(siteUrl);
      }
      const updated = await store.selectSite(
        workspaceId,
        userId,
        siteUrl,
        now(),
      );
      if (!updated) throw new GscNotConnectedError();
      return {
        connected: true,
        selectedSiteUrl: siteUrl,
        permissionLevel: match.permissionLevel,
      };
    },

    async performance(workspaceId, userId, input, options = {}) {
      const normalized = normalizeGscPerformanceInput(input);
      const connection = await loadConnection(workspaceId, userId);
      const siteUrl = normalized.siteUrl ?? connection.selectedSiteUrl;
      if (!siteUrl) throw new GscSiteRequiredError();

      if (siteUrl !== connection.selectedSiteUrl) {
        const properties = await sitesFor(connection);
        const match = properties.find((site) => site.siteUrl === siteUrl);
        if (!match) throw new GscSiteNotFoundError(siteUrl);
        if (match.permissionLevel === "siteUnverifiedUser") {
          throw new GscUnverifiedSiteError(siteUrl);
        }
      }

      const accessToken = await accessTokenFor(connection);
      const rows = await queryGscSearchAnalytics({
        accessToken,
        siteUrl,
        startDate: normalized.startDate,
        endDate: normalized.endDate,
        dimensions: normalized.dimensions,
        rowLimit: options.rowLimit ?? 1000,
        fetchImpl,
      });
      return {
        siteUrl,
        startDate: normalized.startDate,
        endDate: normalized.endDate,
        dimensions: normalized.dimensions,
        rowCount: rows.length,
        rows,
      };
    },
  };
}

export function getGscService(deps: GscServiceDeps = {}): GscService {
  return createGscService(deps);
}

/** Used by the OAuth callback after exchanging the code. */
export async function exchangeGscCode(input: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: GoogleFetch;
}) {
  return exchangeGscAuthorizationCode(input);
}
