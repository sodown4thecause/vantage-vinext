/**
 * The one write path into workspace evidence: hash, chunk, embed, save, then
 * expire older versions of the same source+externalId so retrieval never
 * returns both. Embeddings are optional; without them text search still works.
 */
import { and, eq, gt, isNull, ne, notInArray, or } from "drizzle-orm";

import { sha256Hex } from "@/lib/agent/crypto";
import { getDb } from "@/lib/db/client";
import { evidence, evidenceChunks } from "@/lib/db/schema";
import { getAi, type AiBinding } from "@/lib/rag/ai";
import { chunkDocument, type Chunk } from "@/lib/rag/chunk";
import { embedTexts } from "@/lib/rag/embed";
import { memoryBackend } from "@/lib/workspace/access";

export type IngestDoc = {
  source: string;
  externalId: string;
  title: string;
  body: string;
  url?: string | null;
  contentHash?: string;
  retrievedAt?: string;
  publishedAt?: string | null;
  expiresAt?: string | null;
};
export type EvidenceDocument = Required<IngestDoc>;
export type EvidenceChunk = Chunk & { embedding: number[] | null };

export type SaveEvidence = (workspaceId: string, document: EvidenceDocument, chunks: EvidenceChunk[]) => Promise<void> | void;

export type IngestDeps = {
  save?: SaveEvidence;
  ai?: AiBinding | null;
  embed?: (texts: string[]) => Promise<number[][]>;
  now?: () => Date;
};

type MemoryRow = EvidenceDocument & { workspaceId: string };
const memoryRows: MemoryRow[] = [];
export const resetMemoryEvidence = () => { memoryRows.length = 0; };
export const listMemoryEvidence = (workspaceId: string) => memoryRows.filter((row) => row.workspaceId === workspaceId);

async function saveToDb(workspaceId: string, document: EvidenceDocument, chunks: EvidenceChunk[]): Promise<void> {
  const fields = {
    title: document.title,
    url: document.url,
    body: document.body,
    retrievedAt: new Date(document.retrievedAt),
    publishedAt: document.publishedAt ? new Date(document.publishedAt) : null,
    expiresAt: document.expiresAt ? new Date(document.expiresAt) : null,
  };
  const [row] = await getDb()
    .insert(evidence)
    .values({ workspaceId, source: document.source, externalId: document.externalId, contentHash: document.contentHash, ...fields })
    .onConflictDoUpdate({
      target: [evidence.workspaceId, evidence.source, evidence.externalId, evidence.contentHash],
      set: fields,
    })
    .returning({ id: evidence.id });
  if (!row) throw new Error("Evidence upsert returned no row");

  for (const chunk of chunks) {
    const content = {
      workspaceId,
      headingPath: chunk.headingPath,
      text: chunk.text,
      tokens: chunk.tokens,
      startOffset: chunk.startOffset,
      endOffset: chunk.endOffset,
    };
    await getDb()
      .insert(evidenceChunks)
      .values({ ...content, evidenceId: row.id, ordinal: chunk.ordinal, embedding: chunk.embedding })
      .onConflictDoUpdate({
        target: [evidenceChunks.evidenceId, evidenceChunks.ordinal],
        // Same hash means same text, so a run without AI must not erase an embedding.
        set: { ...content, ...(chunk.embedding ? { embedding: chunk.embedding } : {}) },
      });
  }
}

const saveDefault: SaveEvidence = async (workspaceId, document, chunks) => {
  if (!memoryBackend()) return saveToDb(workspaceId, document, chunks);
  const same = memoryRows.findIndex((row) => row.workspaceId === workspaceId && row.source === document.source &&
    row.externalId === document.externalId && row.contentHash === document.contentHash);
  if (same >= 0) memoryRows.splice(same, 1);
  memoryRows.push({ ...document, workspaceId });
};

async function expire(
  workspaceId: string,
  source: string,
  match: { externalId?: string; keepHash?: string; keepIds?: readonly string[] },
): Promise<void> {
  const now = new Date();
  if (memoryBackend()) {
    for (const row of listMemoryEvidence(workspaceId)) {
      if (row.source !== source || (match.externalId !== undefined && row.externalId !== match.externalId)) continue;
      if (row.contentHash === match.keepHash || match.keepIds?.includes(row.externalId)) continue;
      row.expiresAt = now.toISOString();
    }
    return;
  }
  await getDb()
    .update(evidence)
    .set({ expiresAt: now })
    .where(and(
      eq(evidence.workspaceId, workspaceId),
      eq(evidence.source, source),
      match.externalId !== undefined ? eq(evidence.externalId, match.externalId) : undefined,
      match.keepHash ? ne(evidence.contentHash, match.keepHash) : undefined,
      match.keepIds?.length ? notInArray(evidence.externalId, [...match.keepIds]) : undefined,
      or(isNull(evidence.expiresAt), gt(evidence.expiresAt, now)),
    ));
}

/** Expires a source's evidence, except the listed ids. */
export const retireEvidence = (workspaceId: string, source: string, keepIds: readonly string[] = []) =>
  expire(workspaceId, source, { keepIds });

/** Expires only the listed documents of a source. */
export async function retireDocuments(workspaceId: string, source: string, ids: readonly string[]): Promise<void> {
  for (const externalId of ids) await expire(workspaceId, source, { externalId });
}

/** Chunks, embeds and saves documents. Does not touch older versions. */
export async function writeEvidence(workspaceId: string, documents: EvidenceDocument[], deps: IngestDeps = {}): Promise<void> {
  if (documents.length === 0) return;
  const ai = deps.ai !== undefined ? deps.ai : deps.embed ? null : await getAi();
  const embed = deps.embed ?? (ai ? (texts: string[]) => embedTexts(texts, ai) : undefined);
  const save = deps.save ?? saveDefault;

  for (const document of documents) {
    const chunks = chunkDocument({ title: document.title, body: document.body });
    let embeddings: number[][] | undefined;
    if (chunks.length > 0 && embed) {
      try {
        const rows = await embed(chunks.map((chunk) => chunk.text));
        if (Array.isArray(rows) && rows.length === chunks.length) embeddings = rows;
      } catch {
        // Keep lexical evidence when embeddings are unavailable.
      }
    }
    await save(workspaceId, document, chunks.map((chunk, index) => ({ ...chunk, embedding: embeddings?.[index] ?? null })));
  }
}

export async function ingestEvidence(workspaceId: string, docs: IngestDoc[], deps: IngestDeps = {}): Promise<void> {
  const at = (deps.now?.() ?? new Date()).toISOString();
  // The last version of a document wins, as it would in two separate calls.
  const latest = new Map(docs.map((doc) => [JSON.stringify([doc.source, doc.externalId]), doc]));
  const documents: EvidenceDocument[] = [];
  for (const doc of latest.values()) {
    if (!doc.body.trim()) continue;
    documents.push({
      url: null,
      publishedAt: null,
      expiresAt: null,
      retrievedAt: at,
      ...doc,
      contentHash: doc.contentHash ?? await sha256Hex(`${doc.title}\n${doc.body}`),
    });
  }
  await writeEvidence(workspaceId, documents, deps);
  // An injected save owns its own storage, so there is nothing of ours to expire.
  if (deps.save) return;
  for (const { source, externalId, contentHash } of documents) {
    await expire(workspaceId, source, { externalId, keepHash: contentHash });
  }
}
