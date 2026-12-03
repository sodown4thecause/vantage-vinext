import { memoryBackend } from "@/lib/workspace/access";
import { appendNeonLedgerEntry, readActiveNeonLedger, readNeonLedgerEntry } from "./neon-store";
import { InvalidLedgerSupersession, ledgerEntryInput, ledgerTimestamp, ledgerTopic, type LedgerEntry, type LedgerEntryInput, type LedgerFilters } from "./types";

const workspaces = new Map<string, Map<string, LedgerEntry>>();

export { InvalidLedgerSupersession };

function workspaceEntries(workspaceId: string) {
  if (!memoryBackend()) throw new Error("Use the async ledger store outside memory mode");
  return workspaces.get(workspaceId);
}

export function appendLedgerEntry(workspaceId: string, input: LedgerEntryInput): LedgerEntry {
  const existing = workspaceEntries(workspaceId);
  const fields = ledgerEntryInput.parse(input);
  if (fields.supersedesId && !existing?.has(fields.supersedesId)) {
    throw new InvalidLedgerSupersession();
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
  filters: LedgerFilters = {},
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

export async function appendLedgerEntryAsync(workspaceId: string, input: LedgerEntryInput): Promise<LedgerEntry> {
  return memoryBackend() ? appendLedgerEntry(workspaceId, input) : appendNeonLedgerEntry(workspaceId, input);
}

export async function readLedgerEntryAsync(workspaceId: string, id: string): Promise<LedgerEntry | undefined> {
  return memoryBackend() ? readLedgerEntry(workspaceId, id) : readNeonLedgerEntry(workspaceId, id);
}

export async function readActiveLedgerAsync(workspaceId: string, filters: LedgerFilters = {}): Promise<LedgerEntry[]> {
  return memoryBackend() ? readActiveLedger(workspaceId, filters) : readActiveNeonLedger(workspaceId, filters);
}
