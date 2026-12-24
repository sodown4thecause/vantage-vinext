import type { LedgerEntryInput } from "@/lib/ledger/types";
import type { FollowUpObservation, FollowUpWatch } from "./types";

/** Cited outcome entry: the reply that carried the signal, fixed wording, no community text. */
export function outcomeEntry(watch: FollowUpWatch, observation: FollowUpObservation): LedgerEntryInput {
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
