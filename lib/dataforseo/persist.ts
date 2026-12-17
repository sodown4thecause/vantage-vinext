import { sha256Hex } from "@/lib/agent/crypto";
import { getDb } from "@/lib/db/client";
import { evidence, evidenceChunks } from "@/lib/db/schema";
import { getAi, type AiBinding } from "@/lib/rag/ai";
import { chunkDocument, type Chunk } from "@/lib/rag/chunk";
import { embedTexts } from "@/lib/rag/embed";

import type { DataForSeoObservation } from "./client";

const EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TITLE_CHARS = 160;

export type SeoEvidenceDocument = {
  source: string;
  externalId: string;
  contentHash: string;
  title: string;
  url: string;
  body: string;
  retrievedAt: string;
  publishedAt: null;
  expiresAt: string;
};

export type SeoEvidenceChunk = Chunk & {
  embedding: number[] | null;
};

export type SaveSeoEvidence = (
  workspaceId: string,
  document: SeoEvidenceDocument,
  chunks: SeoEvidenceChunk[],
) => Promise<void> | void;

export type PersistSeoDeps = {
  saveEvidence?: SaveSeoEvidence;
  ai?: AiBinding | null;
  embed?: (texts: string[]) => Promise<number[][]>;
};

async function toEvidenceDocument(
  observation: DataForSeoObservation,
): Promise<SeoEvidenceDocument> {
  const source = `dataforseo:${observation.capability}`;
  const observedAtMs = Date.parse(observation.observedAt);
  if (!Number.isFinite(observedAtMs)) {
    throw new Error("DataForSEO observation has an invalid observedAt timestamp");
  }
  const externalId = await sha256Hex(
    `${source}:${observation.capability}:${observation.sourceUrl}:${observation.observedAt}`,
  );
  const contentHash = await sha256Hex(observation.summary);
  const collapsed = observation.summary.replace(/\s+/g, " ").trim();
  const title = collapsed
    ? collapsed.length > MAX_TITLE_CHARS
      ? `${collapsed.slice(0, MAX_TITLE_CHARS - 3)}...`
      : collapsed
    : `DataForSEO ${observation.capability} observation`;

  return {
    source,
    externalId,
    contentHash,
    title,
    url: observation.sourceUrl,
    body: observation.summary,
    retrievedAt: observation.observedAt,
    publishedAt: null,
    expiresAt: new Date(observedAtMs + EXPIRY_MS).toISOString(),
  };
}

async function saveEvidenceToDb(
  workspaceId: string,
  document: SeoEvidenceDocument,
  chunks: SeoEvidenceChunk[],
): Promise<void> {
  const retrievedAt = new Date(document.retrievedAt);
  const expiresAt = new Date(document.expiresAt);
  const [row] = await getDb()
    .insert(evidence)
    .values({
      workspaceId,
      source: document.source,
      externalId: document.externalId,
      contentHash: document.contentHash,
      title: document.title,
      url: document.url,
      body: document.body,
      retrievedAt,
      publishedAt: document.publishedAt,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [
        evidence.workspaceId,
        evidence.source,
        evidence.externalId,
        evidence.contentHash,
      ],
      set: {
        title: document.title,
        url: document.url,
        body: document.body,
        retrievedAt,
        publishedAt: document.publishedAt,
        expiresAt,
      },
    })
    .returning({ id: evidence.id });
  if (!row) throw new Error("Evidence upsert returned no row");

  for (const chunk of chunks) {
    await getDb()
      .insert(evidenceChunks)
      .values({
        workspaceId,
        evidenceId: row.id,
        ordinal: chunk.ordinal,
        headingPath: chunk.headingPath,
        text: chunk.text,
        tokens: chunk.tokens,
        startOffset: chunk.startOffset,
        endOffset: chunk.endOffset,
        embedding: chunk.embedding,
      })
      .onConflictDoUpdate({
        target: [evidenceChunks.evidenceId, evidenceChunks.ordinal],
        set: {
          workspaceId,
          headingPath: chunk.headingPath,
          text: chunk.text,
          tokens: chunk.tokens,
          startOffset: chunk.startOffset,
          endOffset: chunk.endOffset,
          embedding: chunk.embedding,
        },
      });
  }
}

export async function persistSeoObservations(
  workspaceId: string,
  observations: DataForSeoObservation[],
  deps: PersistSeoDeps = {},
): Promise<void> {
  if (observations.length === 0) return;

  const ai =
    deps.ai !== undefined ? deps.ai : deps.embed ? null : await getAi();
  const saveEvidence = deps.saveEvidence ?? saveEvidenceToDb;

  for (const observation of observations) {
    const document = await toEvidenceDocument(observation);
    const baseChunks = chunkDocument({
      title: document.title,
      body: document.body,
    });
    const texts = baseChunks.map((chunk) => chunk.text);
    let embeddings: number[][] | undefined;

    if (texts.length > 0 && (deps.embed || ai)) {
      try {
        let rows: number[][] | undefined;
        if (deps.embed) {
          rows = await deps.embed(texts);
        } else if (ai) {
          rows = await embedTexts(texts, ai);
        }
        if (Array.isArray(rows) && rows.length === texts.length) {
          embeddings = rows;
        }
      } catch {
        // Keep lexical evidence when embeddings are unavailable.
      }
    }

    const chunks: SeoEvidenceChunk[] = baseChunks.map((chunk, index) => ({
      ...chunk,
      embedding: embeddings?.[index] ?? null,
    }));
    await saveEvidence(workspaceId, document, chunks);
  }
}
