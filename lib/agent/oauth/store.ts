import { and, eq, gt, isNull, or, sql } from "drizzle-orm";

import type { AgentScope } from "@/lib/agent/config";
import { getDb } from "@/lib/db/client";
import {
  oauthAuthorizationCodes,
  oauthClients,
  oauthTokens,
  usageEvents,
} from "@/lib/db/schema";

export type OAuthClientRecord = {
  id: string;
  name: string;
  redirectUris: string[];
};

export type AuthorizationCodeRecord = {
  clientId: string;
  userId: string;
  workspaceId: string;
  scopes: AgentScope[];
  redirectUri: string;
  codeChallenge: string;
};

export type TokenRecord = {
  kind: "access" | "refresh";
  clientId: string;
  userId: string;
  workspaceId: string;
  scopes: AgentScope[];
  audience: string;
  expiresAt: Date;
  revokedAt: Date | null;
  /** Family root: the first refresh token in this rotation chain. Null on issue. */
  rotatedFrom: string | null;
};

export type AuditEntry = {
  event: string;
  clientId?: string | null;
  userId?: string | null;
  workspaceId?: string | null;
  ipHash?: string | null;
  detail?: Record<string, unknown>;
};

/**
 * Everything the OAuth flows need from storage. An interface so the flows can be
 * tested without a database and the store can evolve without touching them.
 */
export type AgentStore = {
  getClient(clientId: string): Promise<OAuthClientRecord | null>;
  createClient(input: OAuthClientRecord): Promise<void>;
  touchClient(clientId: string, now: Date): Promise<void>;
  createAuthorizationCode(input: {
    codeHash: string;
    clientId: string;
    userId: string;
    workspaceId: string;
    scopes: AgentScope[];
    redirectUri: string;
    codeChallenge: string;
    expiresAt: Date;
  }): Promise<void>;
  /** Atomically marks the code used. Null when it is unknown, used or expired. */
  consumeAuthorizationCode(
    codeHash: string,
    now: Date,
  ): Promise<AuthorizationCodeRecord | null>;
  createToken(input: {
    tokenHash: string;
    kind: "access" | "refresh";
    clientId: string;
    userId: string;
    workspaceId: string;
    scopes: AgentScope[];
    audience: string;
    expiresAt: Date;
    rotatedFrom?: string | null;
  }): Promise<void>;
  findToken(tokenHash: string): Promise<TokenRecord | null>;
  /** Atomically revokes. False means it was already revoked or unknown. */
  revokeToken(tokenHash: string, now: Date): Promise<boolean>;
  /**
   * Revokes a whole rotation family: the root refresh token and every token
   * rotated from it. Used when a rotated refresh token is replayed, because that
   * grant is compromised.
   */
  revokeTokenFamily(rootHash: string, now: Date): Promise<number>;
  audit(entry: AuditEntry): Promise<void>;
};

export function drizzleAgentStore(): AgentStore {
  return {
    async getClient(clientId) {
      const [row] = await getDb()
        .select()
        .from(oauthClients)
        .where(eq(oauthClients.clientId, clientId))
        .limit(1);
      return row
        ? {
            id: row.clientId,
            name: row.clientName,
            redirectUris: row.redirectUris ?? [],
          }
        : null;
    },

    async createClient(input) {
      await getDb().insert(oauthClients).values({
        clientId: input.id,
        clientName: input.name,
        redirectUris: input.redirectUris,
      });
    },

    async touchClient(clientId, now) {
      await getDb()
        .update(oauthClients)
        .set({ lastUsedAt: now })
        .where(eq(oauthClients.clientId, clientId));
    },

    async createAuthorizationCode(input) {
      await getDb().insert(oauthAuthorizationCodes).values(input);
    },

    async consumeAuthorizationCode(codeHash, now) {
      // One statement: the WHERE clause is the single-use and expiry check, so
      // two concurrent exchanges cannot both succeed.
      const rows = await getDb()
        .update(oauthAuthorizationCodes)
        .set({ consumedAt: now })
        .where(
          and(
            eq(oauthAuthorizationCodes.codeHash, codeHash),
            isNull(oauthAuthorizationCodes.consumedAt),
            gt(oauthAuthorizationCodes.expiresAt, now),
          ),
        )
        .returning();
      const row = rows[0];
      if (!row) return null;
      return {
        clientId: row.clientId,
        userId: row.userId,
        workspaceId: row.workspaceId,
        scopes: (row.scopes ?? []) as AgentScope[],
        redirectUri: row.redirectUri,
        codeChallenge: row.codeChallenge,
      };
    },

    async createToken(input) {
      await getDb().insert(oauthTokens).values({
        tokenHash: input.tokenHash,
        kind: input.kind,
        clientId: input.clientId,
        userId: input.userId,
        workspaceId: input.workspaceId,
        scopes: input.scopes,
        audience: input.audience,
        expiresAt: input.expiresAt,
        rotatedFrom: input.rotatedFrom ?? null,
      });
    },

    async findToken(tokenHash) {
      const [row] = await getDb()
        .select()
        .from(oauthTokens)
        .where(eq(oauthTokens.tokenHash, tokenHash))
        .limit(1);
      if (!row) return null;
      return {
        kind: row.kind as "access" | "refresh",
        clientId: row.clientId,
        userId: row.userId,
        workspaceId: row.workspaceId,
        scopes: (row.scopes ?? []) as AgentScope[],
        audience: row.audience,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt,
        rotatedFrom: row.rotatedFrom,
      };
    },

    async revokeToken(tokenHash, now) {
      const rows = await getDb()
        .update(oauthTokens)
        .set({ revokedAt: now })
        .where(
          and(eq(oauthTokens.tokenHash, tokenHash), isNull(oauthTokens.revokedAt)),
        )
        .returning({ tokenHash: oauthTokens.tokenHash });
      return rows.length > 0;
    },

    async revokeTokenFamily(rootHash, now) {
      const rows = await getDb()
        .update(oauthTokens)
        .set({ revokedAt: now })
        .where(
          and(
            or(
              eq(oauthTokens.tokenHash, rootHash),
              eq(oauthTokens.rotatedFrom, rootHash),
            ),
            isNull(oauthTokens.revokedAt),
          ),
        )
        .returning({ tokenHash: oauthTokens.tokenHash });
      return rows.length;
    },

    async audit(entry) {
      await getDb()
        .insert(usageEvents)
        .values({
          workspaceId: entry.workspaceId ?? null,
          kind: `agent.${entry.event}`,
          meta: {
            clientId: entry.clientId ?? null,
            userId: entry.userId ?? null,
            ipHash: entry.ipHash ?? null,
            ...(entry.detail ?? {}),
          },
        });
    },
  };
}

/** Row count helper for the in-memory fallback assertions in tests. */
export async function countAgentEvents(kind: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(usageEvents)
    .where(eq(usageEvents.kind, kind));
  return row?.n ?? 0;
}
