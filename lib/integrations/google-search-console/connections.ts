import { and, eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { googleSearchConsoleConnections } from "@/lib/db/schema";
import { memoryBackend } from "@/lib/workspace/access";

export type GscConnectionRecord = {
  workspaceId: string;
  userId: string;
  encryptedRefreshToken: string;
  selectedSiteUrl: string | null;
  scopes: string[];
  connectedAt: Date;
  updatedAt: Date;
};

export type GscConnectionStore = {
  get(workspaceId: string, userId: string): Promise<GscConnectionRecord | null>;
  upsert(input: {
    workspaceId: string;
    userId: string;
    encryptedRefreshToken: string;
    selectedSiteUrl: string | null;
    scopes: string[];
    connectedAt: Date;
    updatedAt: Date;
  }): Promise<void>;
  /** Returns false when there is no connection to update. */
  selectSite(
    workspaceId: string,
    userId: string,
    siteUrl: string,
    updatedAt: Date,
  ): Promise<boolean>;
  /** Stores a refresh token Google rotated during refresh. */
  updateRefreshToken(
    workspaceId: string,
    userId: string,
    encryptedRefreshToken: string,
    scopes: string[],
    updatedAt: Date,
  ): Promise<void>;
};

export function drizzleGscConnectionStore(): GscConnectionStore {
  return {
    async get(workspaceId, userId) {
      const [row] = await getDb()
        .select()
        .from(googleSearchConsoleConnections)
        .where(
          and(
            eq(googleSearchConsoleConnections.workspaceId, workspaceId),
            eq(googleSearchConsoleConnections.userId, userId),
          ),
        )
        .limit(1);
      if (!row) return null;
      return {
        workspaceId: row.workspaceId,
        userId: row.userId,
        encryptedRefreshToken: row.encryptedRefreshToken,
        selectedSiteUrl: row.selectedSiteUrl,
        scopes: row.scopes ?? [],
        connectedAt: row.connectedAt,
        updatedAt: row.updatedAt,
      };
    },

    async upsert(input) {
      await getDb()
        .insert(googleSearchConsoleConnections)
        .values({
          workspaceId: input.workspaceId,
          userId: input.userId,
          encryptedRefreshToken: input.encryptedRefreshToken,
          selectedSiteUrl: input.selectedSiteUrl,
          scopes: input.scopes,
          connectedAt: input.connectedAt,
          updatedAt: input.updatedAt,
        })
        .onConflictDoUpdate({
          target: [
            googleSearchConsoleConnections.workspaceId,
            googleSearchConsoleConnections.userId,
          ],
          set: {
            encryptedRefreshToken: input.encryptedRefreshToken,
            selectedSiteUrl: input.selectedSiteUrl,
            scopes: input.scopes,
            connectedAt: input.connectedAt,
            updatedAt: input.updatedAt,
          },
        });
    },

    async selectSite(workspaceId, userId, siteUrl, updatedAt) {
      const rows = await getDb()
        .update(googleSearchConsoleConnections)
        .set({ selectedSiteUrl: siteUrl, updatedAt })
        .where(
          and(
            eq(googleSearchConsoleConnections.workspaceId, workspaceId),
            eq(googleSearchConsoleConnections.userId, userId),
          ),
        )
        .returning({ workspaceId: googleSearchConsoleConnections.workspaceId });
      return rows.length > 0;
    },

    async updateRefreshToken(
      workspaceId,
      userId,
      encryptedRefreshToken,
      scopes,
      updatedAt,
    ) {
      await getDb()
        .update(googleSearchConsoleConnections)
        .set({ encryptedRefreshToken, scopes, updatedAt })
        .where(
          and(
            eq(googleSearchConsoleConnections.workspaceId, workspaceId),
            eq(googleSearchConsoleConnections.userId, userId),
          ),
        );
    },
  };
}

const memoryConnections = new Map<string, GscConnectionRecord>();

const memoryKey = (workspaceId: string, userId: string) =>
  `${workspaceId}:${userId}`;

export const memoryGscConnectionStore: GscConnectionStore = {
  async get(workspaceId, userId) {
    const row = memoryConnections.get(memoryKey(workspaceId, userId));
    return row
      ? { ...row, scopes: [...row.scopes], connectedAt: new Date(row.connectedAt), updatedAt: new Date(row.updatedAt) }
      : null;
  },

  async upsert(input) {
    memoryConnections.set(
      memoryKey(input.workspaceId, input.userId),
      {
        ...input,
        scopes: [...input.scopes],
        connectedAt: new Date(input.connectedAt),
        updatedAt: new Date(input.updatedAt),
      },
    );
  },

  async selectSite(workspaceId, userId, siteUrl, updatedAt) {
    const key = memoryKey(workspaceId, userId);
    const row = memoryConnections.get(key);
    if (!row) return false;
    memoryConnections.set(key, {
      ...row,
      selectedSiteUrl: siteUrl,
      updatedAt: new Date(updatedAt),
    });
    return true;
  },

  async updateRefreshToken(
    workspaceId,
    userId,
    encryptedRefreshToken,
    scopes,
    updatedAt,
  ) {
    const key = memoryKey(workspaceId, userId);
    const row = memoryConnections.get(key);
    if (!row) return;
    memoryConnections.set(key, {
      ...row,
      encryptedRefreshToken,
      scopes: [...scopes],
      updatedAt: new Date(updatedAt),
    });
  },
};

export function resetMemoryGscConnections(): void {
  memoryConnections.clear();
}

const unavailableStore: GscConnectionStore = {
  async get() {
    return null;
  },
  async upsert() {
    throw new Error("Google Search Console connection store is not configured");
  },
  async selectSite() {
    return false;
  },
  async updateRefreshToken() {
    throw new Error("Google Search Console connection store is not configured");
  },
};

export function getGscConnectionStore(): GscConnectionStore {
  if (memoryBackend()) return memoryGscConnectionStore;
  if (process.env.DATABASE_URL || process.env.TEST_DATABASE_URL) {
    return drizzleGscConnectionStore();
  }
  return unavailableStore;
}
