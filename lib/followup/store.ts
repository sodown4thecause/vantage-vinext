import { appendLedgerEntry } from "@/lib/ledger/store";
import { memoryBackend } from "@/lib/workspace/access";
import {
  checkNeonFollowUpWatch,
  listActiveNeonFollowUpWatches,
  markNeonFollowUpHandled,
  registerNeonFollowUpWatch,
} from "./neon-store";
import { outcomeEntry } from "./outcome-entry";
import type { OutcomeLabeller } from "./outcome-labeller";
import { runOutcomeShadow } from "./outcome-shadow";
import type { DecisionCallSink } from "@/lib/ai/decision-calls";
import {
  FollowUpWatchNotFound,
  registerFollowUpWatchInput,
  type FollowUpCheck,
  type FollowUpReply,
  type FollowUpWatch,
  type RegisterFollowUpWatchInput,
} from "./types";
import { evaluateFollowUpCheck, followUpExpiresAt, followUpWatchStatus } from "./watcher";

export { FollowUpWatchNotFound };

/**
 * Workspace-scoped follow-up watches (Slice B).
 *
 * Isolation: every operation takes workspaceId and keys the store by it; no path
 * reads or writes another workspace's watches, and a foreign watch id is "not
 * found" rather than "forbidden" so ids never leak across workspaces.
 *
 * shortcut: in-memory Map. Migration 0007 (drizzle/0007_followups.sql) is
 * approved and journaled, but the Neon store is not implemented yet; port it
 * like lib/workspace/neon-backend.ts, with the (workspace_id, permalink)
 * unique index carrying the registration dedupe and an atomic update of
 * `outcomes` carrying the outcome idempotency.
 */

const workspaces = new Map<string, Map<string, FollowUpWatch>>();

function workspaceWatches(workspaceId: string): Map<string, FollowUpWatch> | undefined {
  if (!memoryBackend()) throw new Error("Use the async follow-up store outside memory mode");
  return workspaces.get(workspaceId);
}

function requireWatch(workspaceId: string, id: string): FollowUpWatch {
  const watch = workspaceWatches(workspaceId)?.get(id);
  if (!watch) throw new FollowUpWatchNotFound();
  return watch;
}

export function registerFollowUpWatch(
  workspaceId: string,
  input: RegisterFollowUpWatchInput,
  now = Date.now(),
): { watch: FollowUpWatch; created: boolean } {
  workspaceWatches(workspaceId);
  const fields = registerFollowUpWatchInput.parse(input);
  const watches = workspaces.get(workspaceId) ?? new Map<string, FollowUpWatch>();
  const existing = [...watches.values()].find(watch => watch.permalink === fields.permalink);
  if (existing) return { watch: structuredClone(existing), created: false };
  const watch: FollowUpWatch = {
    id: crypto.randomUUID(),
    workspaceId,
    permalink: fields.permalink,
    threadPermalink: fields.threadPermalink ?? fields.permalink,
    postedAt: fields.postedAt,
    expiresAt: followUpExpiresAt(fields.postedAt),
    status: "active",
    outcomes: {},
    createdAt: new Date(now).toISOString(),
  };
  watches.set(watch.id, watch);
  workspaces.set(workspaceId, watches);
  return { watch: structuredClone(watch), created: true };
}

/** Watches that still observe, soonest expiring first. */
export function listActiveFollowUpWatches(workspaceId: string, now = Date.now()): FollowUpWatch[] {
  const active = [...(workspaceWatches(workspaceId)?.values() ?? [])]
    .filter(watch => followUpWatchStatus(watch, now) === "active")
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  return structuredClone(active);
}

export function markFollowUpHandled(workspaceId: string, id: string, now = Date.now()): FollowUpWatch {
  const watch = requireWatch(workspaceId, id);
  if (watch.status !== "handled") {
    watch.status = "handled";
    watch.handledAt = new Date(now).toISOString();
  }
  return structuredClone(watch);
}

/**
 * Runs one check and records each observed outcome signal once. Replaying the
 * same replies, or a later reply carrying the same signal, appends nothing.
 */
export function checkFollowUpWatch(
  workspaceId: string,
  id: string,
  replies: readonly FollowUpReply[],
  now = Date.now(),
): { watch: FollowUpWatch; check: FollowUpCheck; recorded: number } {
  const watch = requireWatch(workspaceId, id);
  const check = evaluateFollowUpCheck(watch, replies, { now });
  let recorded = 0;
  for (const observation of check.outcomes) {
    if (watch.outcomes[observation.signal]) continue;
    const entry = appendLedgerEntry(workspaceId, outcomeEntry(watch, observation));
    watch.outcomes[observation.signal] = { ledgerEntryId: entry.id, recordedAt: entry.createdAt };
    recorded += 1;
  }
  return { watch: structuredClone(watch), check, recorded };
}

export async function registerFollowUpWatchAsync(
  workspaceId: string,
  input: RegisterFollowUpWatchInput,
  now = Date.now(),
): Promise<{ watch: FollowUpWatch; created: boolean }> {
  return memoryBackend()
    ? registerFollowUpWatch(workspaceId, input, now)
    : registerNeonFollowUpWatch(workspaceId, input, now);
}

export async function listActiveFollowUpWatchesAsync(
  workspaceId: string,
  now = Date.now(),
): Promise<FollowUpWatch[]> {
  return memoryBackend()
    ? listActiveFollowUpWatches(workspaceId, now)
    : listActiveNeonFollowUpWatches(workspaceId, now);
}

export async function markFollowUpHandledAsync(
  workspaceId: string,
  id: string,
  now = Date.now(),
): Promise<FollowUpWatch> {
  if (memoryBackend()) return markFollowUpHandled(workspaceId, id, now);
  const watch = await markNeonFollowUpHandled(workspaceId, id, now);
  if (!watch) throw new FollowUpWatchNotFound();
  return watch;
}

export async function checkFollowUpWatchAsync(
  workspaceId: string,
  id: string,
  replies: readonly FollowUpReply[],
  now = Date.now(),
  options: {
    labeller?: OutcomeLabeller | null;
    decisionSink?: DecisionCallSink;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<{ watch: FollowUpWatch; check: FollowUpCheck; recorded: number }> {
  let result: { watch: FollowUpWatch; check: FollowUpCheck; recorded: number } | null;
  if (memoryBackend()) {
    result = checkFollowUpWatch(workspaceId, id, replies, now);
  } else {
    result = await checkNeonFollowUpWatch(workspaceId, id, replies, now);
    if (!result) throw new FollowUpWatchNotFound();
  }
  // Shadow outcome labeller runs beside the regex; failures never change the check.
  await runOutcomeShadow({
    workspaceId,
    watch: result.watch,
    replies,
    now,
    ...(options.labeller !== undefined ? { labeller: options.labeller } : {}),
    ...(options.decisionSink ? { sink: options.decisionSink } : {}),
    ...(options.env ? { env: options.env } : {}),
  }).catch(() => undefined);
  return result;
}

export function resetFollowUpMemoryStore(): void {
  workspaces.clear();
}
