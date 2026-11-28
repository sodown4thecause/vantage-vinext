import { and, desc, eq, inArray, sql } from "drizzle-orm";

import { getDb, type Db } from "@/lib/db/client";
import { geoCitations, geoObservations, geoRuns } from "@/lib/db/schema";

import { normalizeObservation, promptKey as stablePromptKey } from "./normalize";
import type { GeoProvenanceListOptions, GeoProvenanceStore } from "./repository";
import type {
  GeoAccessMode,
  GeoCitationView,
  GeoObservationStatus,
  GeoObservationView,
  GeoRecordInput,
  GeoRecordResult,
  GeoRunRecord,
} from "./types";

type GeoRunRow = typeof geoRuns.$inferSelect;
type GeoObservationRow = typeof geoObservations.$inferSelect;
type GeoCitationRow = typeof geoCitations.$inferSelect;

function runView(row: GeoRunRow): Omit<GeoRunRecord, "observations"> {
  return {
    runId: row.id,
    workspaceId: row.workspaceId,
    scanRunId: row.scanRunId,
    operationId: row.operationId,
    prompt: row.prompt,
    promptKey: row.promptKey,
    persona: row.persona,
    market: row.market,
    mode: row.mode,
    createdAt: row.createdAt.toISOString(),
  };
}

function observationView(row: GeoObservationRow): Omit<GeoObservationView, "citations"> {
  return {
    observationId: row.id,
    workspaceId: row.workspaceId,
    runId: row.runId,
    engine: row.engine,
    accessMode: row.accessMode as GeoAccessMode,
    status: row.status as GeoObservationStatus,
    model: row.model,
    provider: row.provider,
    latencyMs: row.latencyMs,
    costUsd: row.costUsd,
    error: row.error,
    rawAnswer: row.rawAnswer,
    rawAnswerBlobRef: row.rawAnswerBlobRef,
    metadata: row.metadata ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function citationView(row: GeoCitationRow): GeoCitationView {
  return {
    citationId: row.id,
    workspaceId: row.workspaceId,
    observationId: row.observationId,
    url: row.url,
    domain: row.domain,
    title: row.title,
    snippet: row.snippet,
    position: row.position,
    sourceKind: row.sourceKind,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Neon-backed provenance store. Writes upsert on the schema's unique keys so a
 * retried scan/collector delivery cannot duplicate evidence.
 */
export function createNeonGeoProvenanceStore(db: Db = getDb()): GeoProvenanceStore {
  async function record(input: GeoRecordInput): Promise<GeoRecordResult> {
    const key = stablePromptKey(input.promptKey ?? input.prompt);

    await db
      .insert(geoRuns)
      .values({
        workspaceId: input.workspaceId,
        scanRunId: input.scanRunId ?? null,
        operationId: input.operationId,
        prompt: input.prompt,
        promptKey: key,
        persona: input.persona ?? null,
        market: input.market ?? null,
        mode: input.mode ?? "geo",
      })
      .onConflictDoNothing({
        target: [geoRuns.workspaceId, geoRuns.operationId, geoRuns.promptKey],
      });

    const [run] = await db
      .select({ id: geoRuns.id })
      .from(geoRuns)
      .where(
        and(
          eq(geoRuns.workspaceId, input.workspaceId),
          eq(geoRuns.operationId, input.operationId),
          eq(geoRuns.promptKey, key),
        ),
      )
      .limit(1);
    if (!run) throw new Error("geo provenance: run upsert did not return a row");

    const observationIds: string[] = [];
    for (const raw of input.observations) {
      const { observation, citations } = normalizeObservation(raw);

      const upsertObservation = db
        .insert(geoObservations)
        .values({
          workspaceId: input.workspaceId,
          runId: run.id,
          engine: observation.engine,
          accessMode: observation.accessMode,
          status: observation.status,
          model: observation.model,
          provider: observation.provider,
          latencyMs: observation.latencyMs,
          costUsd: observation.costUsd,
          error: observation.error,
          rawAnswer: observation.rawAnswer,
          rawAnswerBlobRef: observation.rawAnswerBlobRef,
          metadata: observation.metadata,
        })
        .onConflictDoUpdate({
          target: [geoObservations.runId, geoObservations.engine],
          set: {
            accessMode: observation.accessMode,
            status: observation.status,
            model: observation.model,
            provider: observation.provider,
            latencyMs: observation.latencyMs,
            costUsd: observation.costUsd,
            error: observation.error,
            rawAnswer: observation.rawAnswer,
            rawAnswerBlobRef: observation.rawAnswerBlobRef,
            metadata: observation.metadata,
          },
        })
        .returning({ id: geoObservations.id });

      const observationId = sql<string>`(${db.select({ id: geoObservations.id })
        .from(geoObservations)
        .where(and(
          eq(geoObservations.workspaceId, input.workspaceId),
          eq(geoObservations.runId, run.id),
          eq(geoObservations.engine, observation.engine),
        ))})`;
      const deleteCitations = db
        .delete(geoCitations)
        .where(
          and(
            eq(geoCitations.workspaceId, input.workspaceId),
            eq(geoCitations.observationId, observationId),
          ),
        );

      // The upsert holds the observation row lock until its citation set commits.
      const [storedRows] = citations.length > 0
        ? await db.batch([
          upsertObservation,
          deleteCitations,
          db.insert(geoCitations).values(citations.map(citation => ({
            workspaceId: input.workspaceId,
            observationId,
            url: citation.url,
            domain: citation.domain,
            title: citation.title,
            snippet: citation.snippet,
            position: citation.position,
            sourceKind: citation.sourceKind,
          }))),
        ])
        : await db.batch([upsertObservation, deleteCitations]);
      const [stored] = storedRows;
      if (!stored) throw new Error("geo provenance: observation upsert did not return a row");
      observationIds.push(stored.id);
    }

    return { runId: run.id, observationIds };
  }

  async function getRun(
    workspaceId: string,
    runId: string,
  ): Promise<GeoRunRecord | null> {
    const [run] = await db
      .select()
      .from(geoRuns)
      .where(and(eq(geoRuns.workspaceId, workspaceId), eq(geoRuns.id, runId)))
      .limit(1);
    if (!run) return null;

    const observations = await db
      .select()
      .from(geoObservations)
      .where(
        and(
          eq(geoObservations.workspaceId, workspaceId),
          eq(geoObservations.runId, run.id),
        ),
      )
      .orderBy(geoObservations.createdAt);

    const observationIds = observations.map(observation => observation.id);
    const citations = observationIds.length
      ? await db
          .select()
          .from(geoCitations)
          .where(
            and(
              eq(geoCitations.workspaceId, workspaceId),
              inArray(geoCitations.observationId, observationIds),
            ),
          )
          .orderBy(geoCitations.createdAt)
      : [];

    return {
      ...runView(run),
      observations: observations.map(observation => ({
        ...observationView(observation),
        citations: citations
          .filter(citation => citation.observationId === observation.id)
          .map(citationView),
      })),
    };
  }

  async function listRuns(
    workspaceId: string,
    opts: GeoProvenanceListOptions = {},
  ): Promise<GeoRunRecord[]> {
    const limit = opts.limit && opts.limit > 0 ? opts.limit : 50;
    const runs = await db
      .select()
      .from(geoRuns)
      .where(
        and(
          eq(geoRuns.workspaceId, workspaceId),
          opts.operationId === undefined
            ? undefined
            : eq(geoRuns.operationId, opts.operationId),
        ),
      )
      .orderBy(desc(geoRuns.createdAt))
      .limit(limit);
    if (runs.length === 0) return [];

    const runIds = runs.map(run => run.id);
    const observations = await db
      .select()
      .from(geoObservations)
      .where(
        and(
          eq(geoObservations.workspaceId, workspaceId),
          inArray(geoObservations.runId, runIds),
        ),
      )
      .orderBy(geoObservations.createdAt);

    const observationIds = observations.map(observation => observation.id);
    const citations = observationIds.length
      ? await db
          .select()
          .from(geoCitations)
          .where(
            and(
              eq(geoCitations.workspaceId, workspaceId),
              inArray(geoCitations.observationId, observationIds),
            ),
          )
          .orderBy(geoCitations.createdAt)
      : [];

    return runs.map(run => ({
      ...runView(run),
      observations: observations
        .filter(observation => observation.runId === run.id)
        .map(observation => ({
          ...observationView(observation),
          citations: citations
            .filter(citation => citation.observationId === observation.id)
            .map(citationView),
        })),
    }));
  }

  return { record, listRuns, getRun };
}
