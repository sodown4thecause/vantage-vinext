import { eq, sql, type SQL } from "drizzle-orm";

import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import { workspaceContext } from "@/lib/db/schema";
import { memoryBackend } from "@/lib/workspace/access";
import {
  cleanProfilePatch,
  type WorkspaceProfile,
  type WorkspaceProfilePatch,
} from "./profile";

type MergeOptions = {
  clearLists?: boolean;
  /** Only fill empty fields, decided by the write itself so two chats cannot race. */
  fillOnly?: boolean;
};

export interface ProfileStore {
  get(workspaceId: string): Promise<WorkspaceProfile | null>;
  merge(
    workspaceId: string,
    patch: WorkspaceProfilePatch,
    options?: MergeOptions,
  ): Promise<WorkspaceProfile>;
  reset?(): void;
}

function emptyProfile(): WorkspaceProfile {
  return {
    product: null,
    audience: null,
    competitors: [],
    communities: [],
    topics: [],
    website: null,
    market: null,
    updatedAt: null,
  };
}

const memoryProfiles = new Map<string, WorkspaceProfile>();

export function resetMemoryProfileStore(): void {
  memoryProfiles.clear();
}

export const memoryProfileStore: ProfileStore = {
  async get(workspaceId: string): Promise<WorkspaceProfile | null> {
    const existing = memoryProfiles.get(workspaceId);
    if (!existing) return null;
    return {
      ...existing,
      competitors: [...existing.competitors],
      communities: [...existing.communities],
      topics: [...existing.topics],
    };
  },

  async merge(
    workspaceId: string,
    patch: WorkspaceProfilePatch,
    options?: MergeOptions,
  ): Promise<WorkspaceProfile> {
    const current = memoryProfiles.get(workspaceId) ?? emptyProfile();
    const cleaned = cleanProfilePatch(patch, options);
    if (options?.fillOnly) {
      for (const key of Object.keys(cleaned) as (keyof WorkspaceProfilePatch)[]) if (current[key]?.length) delete cleaned[key];
    }
    const next: WorkspaceProfile = {
      ...current,
      ...cleaned,
      competitors: cleaned.competitors ?? [...current.competitors],
      communities: cleaned.communities ?? [...current.communities],
      topics: cleaned.topics ?? [...current.topics],
      updatedAt: new Date().toISOString(),
    };
    memoryProfiles.set(workspaceId, next);
    return {
      ...next,
      competitors: [...next.competitors],
      communities: [...next.communities],
      topics: [...next.topics],
    };
  },

  reset() {
    resetMemoryProfileStore();
  },
};

function rowToProfile(
  row: typeof workspaceContext.$inferSelect,
): WorkspaceProfile {
  return {
    product: row.product ?? null,
    audience: row.audience ?? null,
    competitors: row.competitors ?? [],
    communities: row.communities ?? [],
    topics: row.topics ?? [],
    website: row.website ?? null,
    market: row.market ?? null,
    updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
  };
}

/** Keeps what the row already holds, per column. `excluded` is the value being offered. */
function fillEmpty(patch: WorkspaceProfilePatch): Record<string, SQL> {
  return Object.fromEntries((Object.keys(patch) as (keyof WorkspaceProfilePatch)[]).map((key) => {
    const held = workspaceContext[key];
    const offered = sql.raw(`excluded."${held.name}"`);
    return [key, Array.isArray(patch[key])
      ? sql`case when cardinality(${held}) > 0 then ${held} else ${offered} end`
      : sql`coalesce(nullif(${held}, ''), ${offered})`];
  }));
}

const neonProfileStore: ProfileStore = {
  async get(workspaceId: string): Promise<WorkspaceProfile | null> {
    const [row] = await getDb()
      .select()
      .from(workspaceContext)
      .where(eq(workspaceContext.workspaceId, workspaceId));
    return row ? rowToProfile(row) : null;
  },

  async merge(
    workspaceId: string,
    patch: WorkspaceProfilePatch,
    options?: MergeOptions,
  ): Promise<WorkspaceProfile> {
    const cleaned = cleanProfilePatch(patch, options);
    const updatedAt = new Date();
    const fields = { ...cleaned, updatedAt };
    const [row] = await getDb()
      .insert(workspaceContext)
      .values({ workspaceId, ...fields })
      .onConflictDoUpdate({
        target: workspaceContext.workspaceId,
        set: options?.fillOnly ? { ...fillEmpty(cleaned), updatedAt } : fields,
      })
      .returning();
    if (!row) throw new Error("profile merge returned no row");
    return rowToProfile(row);
  },
};

const unavailableProfileStore: ProfileStore = {
  async get() {
    throw new Error("Profile store is not configured");
  },
  async merge() {
    throw new Error("Profile store is not configured");
  },
};

export function getProfileStore(): ProfileStore {
  if (memoryBackend() || process.env.VANTAGE_INTERVIEW_BACKEND === "memory") {
    return memoryProfileStore;
  }
  if (hasDatabaseUrl()) {
    return neonProfileStore;
  }
  return unavailableProfileStore;
}

export type { WorkspaceProfile, WorkspaceProfilePatch } from "./profile";
