import { and, desc, eq, gt, isNull, lte, notExists, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "@/lib/db/client";
import { workspaceLedger } from "@/lib/db/schema";
import {
  InvalidLedgerSupersession, ledgerEntryInput, ledgerTimestamp, ledgerTopic,
  type LedgerEntry, type LedgerEntryInput, type LedgerFilters,
} from "./types";

function toEntry(row: typeof workspaceLedger.$inferSelect): LedgerEntry {
  const { createdAt, validUntil, evidenceRefId, supersedesId, outcomeSignal, ...fields } = row;
  return {
    ...fields,
    createdAt: createdAt.toISOString(),
    ...(validUntil && { validUntil: validUntil.toISOString() }),
    ...(evidenceRefId !== null && { evidenceRefId }),
    ...(supersedesId !== null && { supersedesId }),
    ...(outcomeSignal !== null && { outcomeSignal }),
  };
}

export async function appendNeonLedgerEntry(workspaceId: string, input: LedgerEntryInput): Promise<LedgerEntry> {
  const fields = ledgerEntryInput.parse(input);
  if (fields.supersedesId && !(await readNeonLedgerEntry(workspaceId, fields.supersedesId))) {
    throw new InvalidLedgerSupersession();
  }
  try {
    const [row] = await getDb().insert(workspaceLedger).values({
      ...fields,
      workspaceId,
      validUntil: fields.validUntil ? new Date(fields.validUntil) : undefined,
    }).returning();
    if (!row) throw new Error("Ledger insert returned no row");
    return toEntry(row);
  } catch (error) {
    // The composite FK also protects against deletion between lookup and insert.
    const cause = (error as Error | undefined)?.cause as { code?: string; constraint?: string } | undefined;
    if (cause?.code === "23503" && cause.constraint === "workspace_ledger_supersedes_fk") {
      throw new InvalidLedgerSupersession();
    }
    throw error;
  }
}

export async function readNeonLedgerEntry(workspaceId: string, id: string): Promise<LedgerEntry | undefined> {
  const [row] = await getDb().select().from(workspaceLedger).where(and(
    eq(workspaceLedger.workspaceId, workspaceId),
    eq(workspaceLedger.id, id),
  )).limit(1);
  return row && toEntry(row);
}

export async function readActiveNeonLedger(workspaceId: string, filters: LedgerFilters): Promise<LedgerEntry[]> {
  const asOf = filters.asOf === undefined ? new Date() : new Date(ledgerTimestamp.parse(filters.asOf));
  const topic = filters.topic === undefined ? undefined : ledgerTopic.parse(filters.topic);
  const db = getDb();
  const successor = alias(workspaceLedger, "successor");
  // A successor visible at the snapshot still supersedes its predecessor after it expires.
  const superseding = db.select({ id: successor.id }).from(successor).where(and(
    eq(successor.workspaceId, workspaceLedger.workspaceId),
    eq(successor.supersedesId, workspaceLedger.id),
    lte(successor.createdAt, asOf),
  ));
  const rows = await db.select().from(workspaceLedger).where(and(
    eq(workspaceLedger.workspaceId, workspaceId),
    lte(workspaceLedger.createdAt, asOf),
    or(isNull(workspaceLedger.validUntil), gt(workspaceLedger.validUntil, asOf)),
    notExists(superseding),
    topic === undefined ? undefined : eq(workspaceLedger.topic, topic),
    filters.kind === undefined ? undefined : eq(workspaceLedger.kind, filters.kind),
  )).orderBy(desc(workspaceLedger.createdAt), desc(workspaceLedger.id));
  return rows.map(toEntry);
}
