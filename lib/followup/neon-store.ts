import { and, asc, eq, gt } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { followupWatches } from "@/lib/db/schema";
import { appendLedgerEntryAsync } from "@/lib/ledger/store";
import { outcomeEntry } from "./outcome-entry";
import {
  registerFollowUpWatchInput,
  type FollowUpCheck,
  type FollowUpReply,
  type FollowUpWatch,
  type RegisterFollowUpWatchInput,
} from "./types";
import { evaluateFollowUpCheck, followUpExpiresAt } from "./watcher";

function toWatch(row: typeof followupWatches.$inferSelect): FollowUpWatch {
  const { postedAt, expiresAt, handledAt, createdAt, ...rest } = row;
  return {
    ...rest,
    postedAt: postedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    ...(handledAt ? { handledAt: handledAt.toISOString() } : {}),
    outcomes: row.outcomes ?? {},
    createdAt: createdAt.toISOString(),
  };
}

export async function registerNeonFollowUpWatch(
  workspaceId: string,
  input: RegisterFollowUpWatchInput,
  now = Date.now(),
): Promise<{ watch: FollowUpWatch; created: boolean }> {
  const fields = registerFollowUpWatchInput.parse(input);
  const [inserted] = await getDb().insert(followupWatches).values({
    workspaceId,
    permalink: fields.permalink,
    threadPermalink: fields.threadPermalink ?? fields.permalink,
    postedAt: new Date(fields.postedAt),
    expiresAt: new Date(followUpExpiresAt(fields.postedAt)),
    status: "active",
    outcomes: {},
    createdAt: new Date(now),
  }).onConflictDoNothing().returning();
  if (inserted) return { watch: toWatch(inserted), created: true };
  const [existing] = await getDb().select().from(followupWatches).where(and(
    eq(followupWatches.workspaceId, workspaceId),
    eq(followupWatches.permalink, fields.permalink),
  )).limit(1);
  if (!existing) throw new Error("Follow-up watch conflict without an existing row");
  return { watch: toWatch(existing), created: false };
}

export async function listActiveNeonFollowUpWatches(
  workspaceId: string,
  now = Date.now(),
): Promise<FollowUpWatch[]> {
  const rows = await getDb().select().from(followupWatches).where(and(
    eq(followupWatches.workspaceId, workspaceId),
    eq(followupWatches.status, "active"),
    gt(followupWatches.expiresAt, new Date(now)),
  )).orderBy(asc(followupWatches.expiresAt));
  return rows.map(toWatch);
}

export async function markNeonFollowUpHandled(
  workspaceId: string,
  id: string,
  now = Date.now(),
): Promise<FollowUpWatch | null> {
  const [updated] = await getDb().update(followupWatches)
    .set({ status: "handled", handledAt: new Date(now) })
    .where(and(
      eq(followupWatches.workspaceId, workspaceId),
      eq(followupWatches.id, id),
      eq(followupWatches.status, "active"),
    )).returning();
  if (updated) return toWatch(updated);
  const [existing] = await getDb().select().from(followupWatches).where(and(
    eq(followupWatches.workspaceId, workspaceId),
    eq(followupWatches.id, id),
  )).limit(1);
  return existing ? toWatch(existing) : null;
}

/**
 * Runs one check against the persisted watch and records each new outcome once.
 * shortcut: outcomes use a read-modify-write update; upgrade with a row lock if
 * concurrent checks on the same watch become possible.
 */
export async function checkNeonFollowUpWatch(
  workspaceId: string,
  id: string,
  replies: readonly FollowUpReply[],
  now = Date.now(),
): Promise<{ watch: FollowUpWatch; check: FollowUpCheck; recorded: number } | null> {
  const [row] = await getDb().select().from(followupWatches).where(and(
    eq(followupWatches.workspaceId, workspaceId),
    eq(followupWatches.id, id),
  )).limit(1);
  if (!row) return null;
  const watch = toWatch(row);
  const check = evaluateFollowUpCheck(watch, replies, { now });
  const outcomes = { ...watch.outcomes };
  let recorded = 0;
  for (const observation of check.outcomes) {
    if (outcomes[observation.signal]) continue;
    const entry = await appendLedgerEntryAsync(workspaceId, outcomeEntry(watch, observation));
    outcomes[observation.signal] = { ledgerEntryId: entry.id, recordedAt: entry.createdAt };
    recorded += 1;
  }
  if (!recorded) return { watch, check, recorded };
  const [updated] = await getDb().update(followupWatches).set({ outcomes }).where(and(
    eq(followupWatches.workspaceId, workspaceId),
    eq(followupWatches.id, id),
  )).returning();
  return updated ? { watch: toWatch(updated), check, recorded } : { watch, check, recorded };
}
