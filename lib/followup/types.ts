import { z } from "zod";

import { canonicalizePermalink } from "@/lib/exemplars/types";
import type { LedgerEntry } from "@/lib/ledger/types";

/**
 * 7-day follow-up watcher (Slice B; DevRelay + Discourse Solved pattern).
 *
 * A founder registers a reply they posted; for seven days the watcher classifies
 * replies on that thread into three actionable signals, and records the Discourse
 * Solved outcome signals in the workspace ledger. Dependency-light contract
 * module: pure types and schemas, no store backend.
 */

/** Discourse Solved outcome vocabulary, shared 1:1 with the workspace ledger. */
export type OutcomeSignal = NonNullable<LedgerEntry["outcomeSignal"]>;

/** The only signals that nudge. `thank_you` and `upvote` are outcomes, never nudges. */
export type FollowUpSignal = "direct_question" | "technical_correction" | "op_confirmed_fix";

/** `expired` is derived from `expiresAt` at read time and never stored. */
export type FollowUpWatchStatus = "active" | "handled" | "expired";

export const FOLLOW_UP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The one permalink contract, reused from the exemplar store so dedup keys on the
 * same canonical form: http(s) only, no embedded credentials, canonicalized.
 */
export const permalinkSchema = z.string().trim().min(1).max(2048).transform((raw, context) => {
  try {
    return canonicalizePermalink(raw);
  } catch {
    context.addIssue({
      code: "custom",
      message: "permalink must be an http(s) URL without credentials",
    });
    return z.NEVER;
  }
});

const postedAtSchema = z.iso.datetime({ offset: true }).refine(
  value => !Number.isNaN(new Date(Date.parse(value) + FOLLOW_UP_WINDOW_MS).getTime()),
  "postedAt is too far from now to start a seven-day watch",
);

/** `threadPermalink` defaults to the reply itself: direct replies still match. */
export const registerFollowUpWatchInput = z.strictObject({
  permalink: permalinkSchema,
  threadPermalink: permalinkSchema.optional(),
  postedAt: postedAtSchema,
});
export type RegisterFollowUpWatchInput = z.input<typeof registerFollowUpWatchInput>;

/** A community reply, supplied by the caller. Untrusted: never fetched here. */
export const followUpReplyInput = z.strictObject({
  id: z.string().trim().min(1).max(200),
  permalink: permalinkSchema,
  threadPermalink: permalinkSchema,
  replyToPermalink: permalinkSchema.optional(),
  body: z.string().max(4000),
  authorIsOp: z.boolean(),
  authorIsFounder: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  /** Raw count. Summed into the `upvote` outcome; never a nudge. */
  upvotes: z.number().int().min(0).max(1_000_000).default(0),
});
export type FollowUpReply = z.output<typeof followUpReplyInput>;

export interface FollowUpOutcome {
  ledgerEntryId: string;
  recordedAt: string;
}

export interface FollowUpWatch {
  id: string;
  workspaceId: string;
  /** Canonical permalink of the founder's reply; dedup identity per workspace. */
  permalink: string;
  /** Canonical permalink of the thread follow-ups must belong to. */
  threadPermalink: string;
  postedAt: string;
  /** postedAt + 7 days. The watch observes nothing at or after this instant. */
  expiresAt: string;
  status: Exclude<FollowUpWatchStatus, "expired">;
  handledAt?: string;
  /** Recorded outcomes keyed by signal: the ledger entry id is the idempotency record. */
  outcomes: Partial<Record<OutcomeSignal, FollowUpOutcome>>;
  createdAt: string;
}

export interface FollowUpNudge {
  signal: FollowUpSignal;
  replyId: string;
  permalink: string;
}

/** An observed outcome with its citation; reply-carrying signals cite that reply. */
export type FollowUpObservation =
  | { signal: "op_confirmed_fix" | "thank_you"; replyId: string; permalink: string }
  | { signal: "upvote"; permalink: string; upvotes: number };

export class FollowUpWatchNotFound extends Error {
  constructor() {
    super("Follow-up watch is unavailable in this workspace");
    this.name = "FollowUpWatchNotFound";
  }
}

export interface FollowUpCheck {
  status: FollowUpWatchStatus;
  /** One per matching reply, in reply order. Empty unless the watch is active. */
  nudges: FollowUpNudge[];
  /** At most one per outcome signal, in vocabulary order. Empty unless active. */
  outcomes: FollowUpObservation[];
}
