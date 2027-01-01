import { z } from "zod";

import type { Spec } from "@/lib/inbox/spec";
import { PLATFORMS, type Platform } from "@/lib/inbox/platform";

/** The inbox wire format, shared by the API route and the browser. */

export const STATUSES = ["new", "answering", "skipped", "all"] as const;
export type InboxStatus = (typeof STATUSES)[number];
export const SORTS = ["newest", "best"] as const;
export type InboxSort = (typeof SORTS)[number];

export const inboxQuerySchema = z.strictObject({
  workspaceId: z.uuid(),
  platform: z.enum(PLATFORMS).optional(),
  status: z.enum(STATUSES).default("new"),
  sort: z.enum(SORTS).default("newest"),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});
export type InboxQuery = z.infer<typeof inboxQuerySchema>;

export type Decision = { action: string | null; skipReason: string | null; replyText: string | null };

export type InboxItem = Decision & {
  threadId: string;
  runId: string;
  platform: Platform;
  /** Null when the stored URL is not a safe http(s) link. */
  url: string | null;
  title: string;
  excerpt: string;
  postedAt: string | null;
  sample: boolean;
  /** From the latest scan that picked this thread. */
  rank: number;
  score: number;
  reason: string;
  intent: string;
  window: string;
  spec: Spec;
};

export type InboxCounts = Record<Platform, number>;
export type InboxPage = { items: InboxItem[]; nextCursor: string | null; counts: InboxCounts };

export const emptyCounts = (): InboxCounts =>
  Object.fromEntries(PLATFORMS.map((platform) => [platform, 0])) as InboxCounts;

export function statusOfAction(action: string | null): Exclude<InboxStatus, "all"> {
  if (action === "use" || action === "edit") return "answering";
  return action ? "skipped" : "new";
}

// The sort value travels as Postgres text, so it round-trips exactly.
const SORT_KEYS: Record<InboxSort, RegExp> = {
  newest: /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d)?$/,
  best: /^-?\d+(\.\d+)?(e-?\d+)?$/,
};

export function encodeCursor(sort: InboxSort, key: string, threadId: string): string {
  return btoa(JSON.stringify([sort, key, threadId]));
}

export function decodeCursor(cursor: string, sort: InboxSort): { key: string; threadId: string } | null {
  try {
    const [from, key, threadId] = JSON.parse(atob(cursor)) as unknown[];
    if (from !== sort || typeof key !== "string" || !SORT_KEYS[sort].test(key)) return null;
    const id = z.uuid().safeParse(threadId);
    return id.success ? { key, threadId: id.data } : null;
  } catch {
    return null;
  }
}
