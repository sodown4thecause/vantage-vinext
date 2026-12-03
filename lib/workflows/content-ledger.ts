import { appendLedgerEntry, readActiveLedger, readLedgerEntry } from "@/lib/ledger/store";
import { ledgerTopic, type LedgerEntry } from "@/lib/ledger/types";

/** Which kind of ledger entry redirected a recommendation. */
export type ProvenanceKind = "correction" | "competitor_event";

export type ProvenanceCitation = {
  label: string;
  sourceUrl: string;
  ledgerEntryId: string;
  kind: ProvenanceKind;
  /** The ledger entry's own summary: the evidence behind the redirect. */
  summary: string;
};

export type ContentRecommendation = {
  action: "baseline" | "pivot" | "skip";
  message: string;
  ledgerConflicts: number;
  provenance: ProvenanceCitation[];
  decisionId?: string;
  /** Ledger topic the redirect is about; absent on the zero-conflict baseline. */
  topic?: string;
};

function recommendationFor(source?: LedgerEntry, decisionId?: string): ContentRecommendation {
  if (!source) {
    return {
      action: "baseline",
      message: "Start with a practical guide that answers one specific reader question. The workspace ledger has zero matching conflicts.",
      ledgerConflicts: 0,
      provenance: [],
    };
  }
  const correction = source.kind === "correction";
  return {
    action: "pivot",
    message: correction
      ? source.summary
      : `For ${source.topic}, publish a troubleshooting guide focused on a specific reader problem instead of repeating the competitor's angle.`,
    ledgerConflicts: correction ? 0 : 1,
    provenance: [{
      label: `${correction ? "Founder correction" : "Pivoted"}: ${source.summary} [ledger ${source.id}]`,
      sourceUrl: source.sourceUrl,
      ledgerEntryId: source.id,
      kind: correction ? "correction" : "competitor_event",
      summary: source.summary,
    }],
    topic: source.topic,
    ...(decisionId ? { decisionId } : {}),
  };
}

function matchesCorrectionTopic(workspaceId: string, correction: LedgerEntry, topic: string): boolean {
  let entry: LedgerEntry | undefined = correction;
  while (entry) {
    if (entry.topic === topic) return true;
    entry = entry.supersedesId ? readLedgerEntry(workspaceId, entry.supersedesId) : undefined;
  }
  return false;
}

export function recommendContent(workspaceId: string, proposedTopic?: string): ContentRecommendation {
  const topic = proposedTopic === undefined ? undefined : ledgerTopic.parse(proposedTopic);
  // A correction can move a decision to another topic, so inspect active corrections across topics.
  const source = readActiveLedger(workspaceId).find(entry => {
    if (entry.kind === "competitor_event") return topic === undefined || entry.topic === topic;
    return entry.kind === "correction" && entry.writtenBy === "founder" &&
      (topic === undefined || matchesCorrectionTopic(workspaceId, entry, topic));
  });
  const recommendation = recommendationFor(source);
  if (source?.kind === "competitor_event") {
    const existingDecision = readActiveLedger(workspaceId, {
      kind: "decision",
      topic: source.topic,
    }).find(
      entry => entry.writtenBy === "workflow:content" && entry.evidenceRefId === source.id,
    );
    const decision = existingDecision ?? appendLedgerEntry(workspaceId, {
      kind: "decision",
      topic: source.topic,
      summary: recommendation.message,
      sourceUrl: source.sourceUrl,
      evidenceRefId: source.id,
      writtenBy: "workflow:content",
    });
    recommendation.decisionId = decision.id;
  }
  return recommendation;
}

/** Durable workflow history records only references. Replay resolves them from the ledger. */
export function replayContentRecommendation(
  workspaceId: string,
  references: { sourceId?: string; decisionId?: string },
): ContentRecommendation {
  if (!references.sourceId) return recommendationFor();
  const source = readLedgerEntry(workspaceId, references.sourceId);
  if (!source) throw new Error("Recorded workspace ledger citation is unavailable");
  return recommendationFor(source, references.decisionId);
}
