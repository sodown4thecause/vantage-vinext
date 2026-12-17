import { describe, expect, it, vi } from "vitest";

import { sha256Hex } from "@/lib/agent/crypto";
import type { DataForSeoObservation } from "@/lib/dataforseo/client";
import {
  persistSeoObservations,
  type SeoEvidenceChunk,
  type SeoEvidenceDocument,
} from "@/lib/dataforseo/persist";
import { chunkDocument } from "@/lib/rag/chunk";

const WS = "11111111-1111-4111-8111-111111111111";
const OBSERVED_AT = "2026-12-17T10:00:00.000Z";

function observation(
  overrides: Partial<DataForSeoObservation> = {},
): DataForSeoObservation {
  return {
    summary: "Example ranking observation",
    sourceUrl: "https://example.com/page",
    observedAt: OBSERVED_AT,
    capability: "serp_snapshot",
    costUsd: 0.05,
    ...overrides,
  };
}

function captureSave() {
  const calls: Array<{
    workspaceId: string;
    document: SeoEvidenceDocument;
    chunks: SeoEvidenceChunk[];
  }> = [];
  const saveEvidence = vi.fn(
    async (
      workspaceId: string,
      document: SeoEvidenceDocument,
      chunks: SeoEvidenceChunk[],
    ) => {
      calls.push({ workspaceId, document, chunks });
    },
  );
  return { calls, saveEvidence };
}

describe("persistSeoObservations", () => {
  it("derives deterministic ids and hashes for the same observation", async () => {
    const first = captureSave();
    const second = captureSave();
    const obs = observation();

    await persistSeoObservations(WS, [obs], {
      saveEvidence: first.saveEvidence,
      ai: null,
    });
    await persistSeoObservations(WS, [obs], {
      saveEvidence: second.saveEvidence,
      ai: null,
    });

    const firstDocument = first.calls[0]!.document;
    const secondDocument = second.calls[0]!.document;
    expect(firstDocument).toEqual(secondDocument);

    const source = `dataforseo:${obs.capability}`;
    expect(firstDocument.source).toBe(source);
    expect(firstDocument.source.startsWith("dataforseo:")).toBe(true);
    expect(firstDocument.externalId).toBe(
      await sha256Hex(
        `${source}:${obs.capability}:${obs.sourceUrl}:${obs.observedAt}`,
      ),
    );
    expect(firstDocument.contentHash).toBe(await sha256Hex(obs.summary));
    expect(firstDocument.url).toBe(obs.sourceUrl);
    expect(firstDocument.body).toBe(obs.summary);
    expect(firstDocument.publishedAt).toBeNull();
    expect(firstDocument.retrievedAt).toBe(obs.observedAt);
    expect(firstDocument.expiresAt).toBe(
      new Date(Date.parse(obs.observedAt) + 7 * 24 * 60 * 60 * 1000).toISOString(),
    );
  });

  it("produces distinct hashes for different summaries and ids for different sources", async () => {
    const { calls, saveEvidence } = captureSave();

    await persistSeoObservations(
      WS,
      [
        observation(),
        observation({ summary: "Different insight" }),
        observation({ sourceUrl: "https://other.example/page" }),
      ],
      { saveEvidence, ai: null },
    );

    expect(calls).toHaveLength(3);
    const [first, differentSummary, differentSource] = calls.map(
      (call) => call.document,
    );
    expect(differentSummary!.contentHash).not.toBe(first!.contentHash);
    expect(differentSource!.externalId).not.toBe(first!.externalId);
  });

  it("calls saveEvidence once per observation with workspace id and valid chunk boundaries", async () => {
    const { calls, saveEvidence } = captureSave();
    const observations = [
      observation({
        summary:
          "First observation with enough text to verify chunk boundaries stay within the body.",
      }),
      observation({
        capability: "backlink_profile",
        summary: "Second observation",
        sourceUrl: "https://example.com/backlinks",
      }),
    ];

    await persistSeoObservations(WS, observations, { saveEvidence, ai: null });

    expect(saveEvidence).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
    for (const [index, call] of calls.entries()) {
      expect(call.workspaceId).toBe(WS);
      const expectedChunks = chunkDocument({
        title: call.document.title,
        body: call.document.body,
      });
      expect(call.chunks.map((chunk) => chunk.ordinal)).toEqual(
        expectedChunks.map((chunk) => chunk.ordinal),
      );
      expect(call.chunks.map((chunk) => chunk.text)).toEqual(
        expectedChunks.map((chunk) => chunk.text),
      );
      expect(call.chunks.length).toBeGreaterThan(0);
      for (const chunk of call.chunks) {
        expect(chunk.startOffset).toBeGreaterThanOrEqual(0);
        expect(chunk.endOffset).toBeGreaterThan(chunk.startOffset);
        expect(chunk.endOffset).toBeLessThanOrEqual(call.document.body.length);
        expect(call.document.body.slice(chunk.startOffset, chunk.endOffset)).toBe(
          chunk.text,
        );
        expect(chunk.embedding).toBeNull();
      }
      expect(call.document.source.startsWith("dataforseo:")).toBe(true);
      expect(call.document.body).toBe(observations[index]!.summary);
    }
  });

  it("embeds chunks when an AI binding is available", async () => {
    const { calls, saveEvidence } = captureSave();
    const vector = () => new Array(768).fill(0.01);
    const ai = {
      run: vi.fn(async (_model: string, input: unknown) => {
        const texts = (input as { text?: string[] }).text ?? [];
        return { data: texts.map(vector) };
      }),
    };

    await persistSeoObservations(WS, [observation()], { saveEvidence, ai });

    expect(ai.run).toHaveBeenCalledTimes(1);
    expect(calls[0]!.chunks.length).toBeGreaterThan(0);
    for (const chunk of calls[0]!.chunks) {
      expect(chunk.embedding).toHaveLength(768);
    }
  });
});
