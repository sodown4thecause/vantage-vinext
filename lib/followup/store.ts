import { appendLedgerEntry } from "@/lib/ledger/store";
import type { LedgerEntryInput } from "@/lib/ledger/types";
import { memoryBackend } from "@/lib/workspace/access";
import {
  registerFollowUpWatchInput,
  type FollowUpCheck,
  type FollowUpObservation,
  type FollowUpReply,
  type FollowUpWatch,
  type RegisterFollowUpWatchInput,
} from "./types";
import { evaluateFollowUpCheck, followUpExpiresAt, followUpWatchStatus } from "./watcher";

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

export class FollowUpWatchNotFound extends Error {
  constructor() {
    super("Follow-up watch is unavailable in this workspace");
    this.name = "FollowUpWatchNotFound";
  }
}

function workspaceWatches(workspaceId: string): Map<string, FollowUpWatch> | undefined {
  if (!memoryBackend()) {
    throw new Error("Follow-up watches are memory-only: migration 0007 is approved; the Neon store is not implemented yet");
  }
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

/** Cited outcome entry: the reply that carried the signal, fixed wording, no community text. */
function outcomeEntry(watch: FollowUpWatch, observation: FollowUpObservation): LedgerEntryInput {
  const outcome = observation.signal === "upvote"
    ? `${observation.upvotes} upvotes across replies on the watched thread.`
    : observation.signal === "op_confirmed_fix"
      ? "The OP confirmed the fix worked."
      : "A reply thanked the founder without confirming a fix.";
  return {
    kind: "outcome",
    topic: new URL(watch.threadPermalink).hostname,
    summary: `Follow-up watch ${watch.id}: ${outcome}`,
    sourceUrl: observation.permalink,
    evidenceRefId: watch.id,
    writtenBy: "system",
    outcomeSignal: observation.signal,
  };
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

export function resetFollowUpMemoryStore(): void {
  workspaces.clear();
}
