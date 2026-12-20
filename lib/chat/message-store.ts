import { asc, eq } from "drizzle-orm";

import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import { workspaceMessages } from "@/lib/db/schema";
import { memoryBackend } from "@/lib/workspace/access";
import type { SavedArtifactLane } from "@/lib/workspace/lanes";

export type ChatLane = SavedArtifactLane;
export type ChatRole = "user" | "assistant" | "system";

export type StoredChatMessage = {
  id: string;
  workspaceId: string;
  lane: ChatLane;
  role: ChatRole;
  parts: unknown[];
  createdAt: string;
};

export type ChatMessageInput = {
  id?: string;
  lane: ChatLane;
  role: ChatRole;
  parts: unknown[];
  createdAt?: string;
};

export interface MessageStore {
  list(workspaceId: string, limit?: number): Promise<StoredChatMessage[]>;
  append(workspaceId: string, messages: ChatMessageInput[]): Promise<void>;
  reset?(): void;
}

const DEFAULT_LIST_LIMIT = 50;

function normalizeMessages(
  workspaceId: string,
  messages: ChatMessageInput[],
): StoredChatMessage[] {
  // Give messages in one batch distinct millisecond timestamps so stored
  // history preserves the input order even when the clock has not ticked.
  const baseMs = Date.now();
  return messages.map((input, index) => ({
    id: input.id ?? crypto.randomUUID(),
    workspaceId,
    lane: input.lane,
    role: input.role,
    parts: [...input.parts],
    createdAt: input.createdAt ?? new Date(baseMs + index).toISOString(),
  }));
}

function copyMessage(message: StoredChatMessage): StoredChatMessage {
  return { ...message, parts: [...message.parts] };
}

/** Last `limit` items (oldest→newest) from an already ascending list. */
function takeLast<T>(items: T[], limit: number | undefined): T[] {
  const take = limit ?? DEFAULT_LIST_LIMIT;
  if (!Number.isFinite(take) || take <= 0) return [];
  return items.slice(-Math.floor(take));
}

const memoryMessages = new Map<string, StoredChatMessage[]>();

export function resetMemoryMessageStore(): void {
  memoryMessages.clear();
}

export const memoryMessageStore: MessageStore = {
  async list(workspaceId: string, limit?: number): Promise<StoredChatMessage[]> {
    const rows = memoryMessages.get(workspaceId) ?? [];
    const sorted = [...rows].sort((a, b) => {
      const byTime = a.createdAt.localeCompare(b.createdAt);
      return byTime !== 0 ? byTime : a.id.localeCompare(b.id);
    });
    return takeLast(sorted, limit).map(copyMessage);
  },

  async append(
    workspaceId: string,
    messages: ChatMessageInput[],
  ): Promise<void> {
    if (messages.length === 0) return;
    const rows = memoryMessages.get(workspaceId) ?? [];
    rows.push(...normalizeMessages(workspaceId, messages));
    memoryMessages.set(workspaceId, rows);
  },

  reset() {
    resetMemoryMessageStore();
  },
};

function rowToMessage(
  row: typeof workspaceMessages.$inferSelect,
): StoredChatMessage {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    lane: row.lane as ChatLane,
    role: row.role as ChatRole,
    parts: Array.isArray(row.parts) ? row.parts : [],
    createdAt: row.createdAt.toISOString(),
  };
}

const neonMessageStore: MessageStore = {
  async list(workspaceId: string, limit?: number): Promise<StoredChatMessage[]> {
    // shortcut: fetch-then-slice; switch to desc+limit+reverse if history grows.
    const rows = await getDb()
      .select()
      .from(workspaceMessages)
      .where(eq(workspaceMessages.workspaceId, workspaceId))
      .orderBy(asc(workspaceMessages.createdAt), asc(workspaceMessages.id));
    return takeLast(rows, limit).map(rowToMessage);
  },

  async append(
    workspaceId: string,
    messages: ChatMessageInput[],
  ): Promise<void> {
    if (messages.length === 0) return;
    const rows = normalizeMessages(workspaceId, messages).map((message) => ({
      id: message.id,
      workspaceId: message.workspaceId,
      lane: message.lane,
      role: message.role,
      parts: message.parts,
      createdAt: new Date(message.createdAt),
    }));
    await getDb().insert(workspaceMessages).values(rows);
  },
};

export function getMessageStore(): MessageStore {
  if (memoryBackend()) return memoryMessageStore;
  if (hasDatabaseUrl()) {
    return neonMessageStore;
  }
  throw new Error("Message store is not configured");
}
