import {
  appendLedgerEntry, appendLedgerEntryAsync, readActiveLedger, readActiveLedgerAsync,
  readLedgerEntry, readLedgerEntryAsync,
} from "@/lib/ledger/store";
import { memoryBackend } from "@/lib/workspace/access";
import { ledgerTopic, type LedgerEntry, type LedgerEntryInput } from "@/lib/ledger/types";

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

function isDecisionFor(entry: LedgerEntry, source: LedgerEntry): boolean {
  return entry.writtenBy === "workflow:content" && entry.evidenceRefId === source.id;
}

function decisionInput(source: LedgerEntry, summary: string): LedgerEntryInput {
  return {
    kind: "decision",
    topic: source.topic,
    summary,
    sourceUrl: source.sourceUrl,
    evidenceRefId: source.id,
    writtenBy: "workflow:content",
  };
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
    }).find(entry => isDecisionFor(entry, source));
    const decision = existingDecision ?? appendLedgerEntry(workspaceId, decisionInput(source, recommendation.message));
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

async function matchesCorrectionTopicAsync(workspaceId: string, correction: LedgerEntry, topic: string): Promise<boolean> {
  let entry: LedgerEntry | undefined = correction;
  while (entry) {
    if (entry.topic === topic) return true;
    entry = entry.supersedesId ? await readLedgerEntryAsync(workspaceId, entry.supersedesId) : undefined;
  }
  return false;
}

export async function recommendContentAsync(workspaceId: string, proposedTopic?: string): Promise<ContentRecommendation> {
  if (memoryBackend()) return recommendContent(workspaceId, proposedTopic);

  const topic = proposedTopic === undefined ? undefined : ledgerTopic.parse(proposedTopic);
  const active = await readActiveLedgerAsync(workspaceId);
  for (const source of active) {
    if (source.kind === "correction" && source.writtenBy === "founder" &&
        (topic === undefined || await matchesCorrectionTopicAsync(workspaceId, source, topic))) {
      return recommendationFor(source);
    }
    if (source.kind === "competitor_event" && (topic === undefined || source.topic === topic)) {
      const recommendation = recommendationFor(source);
      const decision = active.find(entry =>
        entry.kind === "decision" && entry.topic === source.topic && isDecisionFor(entry, source)
      ) ?? await appendLedgerEntryAsync(workspaceId, decisionInput(source, recommendation.message));
      return { ...recommendation, decisionId: decision.id };
    }
  }
  return recommendationFor();
}

export async function replayContentRecommendationAsync(
  workspaceId: string,
  references: { sourceId?: string; decisionId?: string },
): Promise<ContentRecommendation> {
  if (!references.sourceId) return recommendationFor();
  const source = await readLedgerEntryAsync(workspaceId, references.sourceId);
  if (!source) throw new Error("Recorded workspace ledger citation is unavailable");
  return recommendationFor(source, references.decisionId);
}
