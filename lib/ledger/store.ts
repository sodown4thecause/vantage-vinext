import { memoryBackend } from "@/lib/workspace/access";
import { ledgerEntryInput, ledgerTimestamp, ledgerTopic, type LedgerEntry, type LedgerEntryInput } from "./types";

const workspaces = new Map<string, Map<string, LedgerEntry>>();

export class InvalidLedgerSupersession extends Error {}

function workspaceEntries(workspaceId: string) {
  if (!memoryBackend()) throw new Error("Workspace ledger requires approved migration 0006");
  return workspaces.get(workspaceId);
}

export function appendLedgerEntry(workspaceId: string, input: LedgerEntryInput): LedgerEntry {
  const existing = workspaceEntries(workspaceId);
  const fields = ledgerEntryInput.parse(input);
  if (fields.supersedesId && !existing?.has(fields.supersedesId)) {
    throw new InvalidLedgerSupersession("Superseded entry is unavailable in this workspace");
  }
  const entry = {
    ...fields,
    id: crypto.randomUUID(),
    workspaceId,
    createdAt: new Date().toISOString(),
  };
  const entries = existing ?? new Map<string, LedgerEntry>();
  entries.set(entry.id, entry);
  workspaces.set(workspaceId, entries);
  return structuredClone(entry);
}

export function readLedgerEntry(workspaceId: string, id: string): LedgerEntry | undefined {
  return structuredClone(workspaceEntries(workspaceId)?.get(id));
}

export function readActiveLedger(
  workspaceId: string,
  filters: { topic?: string; kind?: LedgerEntry["kind"]; asOf?: string } = {},
): LedgerEntry[] {
  const entries = workspaceEntries(workspaceId);
  const asOf = filters.asOf === undefined ? Date.now() : Date.parse(ledgerTimestamp.parse(filters.asOf));
  const topic = filters.topic === undefined ? undefined : ledgerTopic.parse(filters.topic);
  const visible = [...(entries?.values() ?? [])].filter(entry => Date.parse(entry.createdAt) <= asOf);
  // Supersession is permanent once recorded, even if the successor later expires.
  const superseded = new Set(visible.map(entry => entry.supersedesId));
  const active = visible.filter(entry =>
    !superseded.has(entry.id) &&
    (entry.validUntil === undefined || Date.parse(entry.validUntil) > asOf) &&
    (topic === undefined || entry.topic === topic) &&
    (filters.kind === undefined || entry.kind === filters.kind)
  );
  return structuredClone(active.reverse());
}
