import { sha256Hex } from "@/lib/agent/crypto";
import type { AiBinding } from "@/lib/rag/ai";
import type { Chunk } from "@/lib/rag/chunk";
import { writeEvidence, type SaveEvidence } from "@/lib/rag/ingest";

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

export async function persistSeoObservations(
  workspaceId: string,
  observations: DataForSeoObservation[],
  deps: PersistSeoDeps = {},
): Promise<void> {
  if (observations.length === 0) return;
  // Each observation has its own externalId, so there are no older versions to
  // retire: the shared write path is all that is needed.
  await writeEvidence(workspaceId, await Promise.all(observations.map(toEvidenceDocument)), {
    ai: deps.ai,
    embed: deps.embed,
    save: deps.saveEvidence as SaveEvidence | undefined,
  });
}
