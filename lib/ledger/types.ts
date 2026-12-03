import { z } from "zod";

export const ledgerKind = z.enum(["competitor_event", "decision", "correction", "profile_fact", "outcome"]);
export const outcomeSignal = z.enum(["op_confirmed_fix", "thank_you", "upvote"]);
const ledgerWriter = z.enum(["workflow:gtm", "workflow:visibility", "workflow:content", "founder", "system"]);

export const ledgerTopic = z.string().trim().min(1).max(200).transform(topic => topic.toLowerCase());
export const ledgerTimestamp = z.iso.datetime({ offset: true });
const sourceUrl = z.url({ protocol: /^https?$/ }).refine(value => {
  if (!/^https?:\/\//i.test(value)) return false;
  const url = URL.parse(value);
  return url !== null && !url.username && !url.password;
});

export const ledgerEntryInput = z.strictObject({
  kind: ledgerKind,
  topic: ledgerTopic,
  summary: z.string().trim().min(1).max(4000),
  sourceUrl,
  evidenceRefId: z.string().trim().min(1).max(200).optional(),
  supersedesId: z.uuid().optional(),
  validUntil: ledgerTimestamp.optional(),
  writtenBy: ledgerWriter,
  outcomeSignal: outcomeSignal.optional(),
}).refine(entry => entry.kind === "outcome" || entry.outcomeSignal === undefined);

export type LedgerEntryInput = z.input<typeof ledgerEntryInput>;
export type LedgerEntry = z.output<typeof ledgerEntryInput> & {
  id: string;
  workspaceId: string;
  createdAt: string;
};

export type LedgerFilters = { topic?: string; kind?: LedgerEntry["kind"]; asOf?: string };

export class InvalidLedgerSupersession extends Error {
  constructor() {
    super("Superseded entry is unavailable in this workspace");
  }
}
