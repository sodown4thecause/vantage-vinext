import { normalizeObservation, promptKey as stablePromptKey } from "./normalize";
import type { GeoProvenanceListOptions, GeoProvenanceStore } from "./repository";
import type {
  GeoCitationView,
  GeoObservationView,
  GeoRecordInput,
  GeoRecordResult,
  GeoRunRecord,
} from "./types";

type StoredRun = Omit<GeoRunRecord, "observations">;
type StoredObservation = Omit<GeoObservationView, "citations">;
type StoredCitation = GeoCitationView;

function now(): string {
  return new Date().toISOString();
}

function runKey(workspaceId: string, operationId: string, key: string): string {
  return `${workspaceId}\u0000${operationId}\u0000${key}`;
}

function observationKey(runId: string, engine: string): string {
  return `${runId}\u0000${engine}`;
}

/**
 * In-memory adapter for tests and local flows. Same idempotency and workspace
 * rules as the Neon adapter, without a database.
 */
export function createMemoryGeoProvenanceStore(): GeoProvenanceStore {
  const runs = new Map<string, StoredRun>();
  const runsByKey = new Map<string, StoredRun>();
  const observations = new Map<string, StoredObservation>();
  const observationsByKey = new Map<string, StoredObservation>();
  const citationsByObservation = new Map<string, StoredCitation[]>();

  async function record(input: GeoRecordInput): Promise<GeoRecordResult> {
    const key = stablePromptKey(input.promptKey ?? input.prompt);
    const lookup = runKey(input.workspaceId, input.operationId, key);
    const timestamp = now();

    let run = runsByKey.get(lookup);
    if (!run) {
      run = {
        id: crypto.randomUUID(),
        workspaceId: input.workspaceId,
        scanRunId: input.scanRunId ?? null,
        operationId: input.operationId,
        prompt: input.prompt,
        promptKey: key,
        persona: input.persona ?? null,
        market: input.market ?? null,
        mode: input.mode ?? "geo",
        createdAt: timestamp,
      };
      runsByKey.set(lookup, run);
      runs.set(run.id, run);
    } else {
      // Keep the latest run context when a retry carries richer metadata.
      run.prompt = input.prompt;
      run.scanRunId = input.scanRunId ?? run.scanRunId;
      run.persona = input.persona ?? run.persona;
      run.market = input.market ?? run.market;
      run.mode = input.mode ?? run.mode;
    }

    const observationIds: string[] = [];
    for (const raw of input.observations) {
      const { observation, citations } = normalizeObservation(raw);
      const obsLookup = observationKey(run.id, observation.engine);
      let stored = observationsByKey.get(obsLookup);
      if (!stored) {
        stored = {
          id: crypto.randomUUID(),
          runId: run.id,
          workspaceId: input.workspaceId,
          createdAt: timestamp,
          ...observation,
        };
        observationsByKey.set(obsLookup, stored);
        observations.set(stored.id, stored);
      } else {
        Object.assign(stored, observation);
      }

      // A retry replaces the citation set for that observation, so the stored
      // evidence matches the latest attempt without accumulating duplicates.
      citationsByObservation.set(
        stored.id,
        citations.map(citation => ({
          id: crypto.randomUUID(),
          workspaceId: input.workspaceId,
          observationId: stored!.id,
          createdAt: timestamp,
          ...citation,
        })),
      );
      observationIds.push(stored.id);
    }

    return { runId: run.id, observationIds };
  }

  async function getRun(
    workspaceId: string,
    runId: string,
  ): Promise<GeoRunRecord | null> {
    const run = runs.get(runId);
    if (!run || run.workspaceId !== workspaceId) return null;
    return {
      ...run,
      observations: [...observations.values()]
        .filter(observation => observation.runId === run.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(observation => ({
          ...observation,
          citations: [...(citationsByObservation.get(observation.id) ?? [])],
        })),
    };
  }

  async function listRuns(
    workspaceId: string,
    opts: GeoProvenanceListOptions = {},
  ): Promise<GeoRunRecord[]> {
    const limit = opts.limit && opts.limit > 0 ? opts.limit : 50;
    return [...runs.values()]
      .filter(
        run =>
          run.workspaceId === workspaceId &&
          (opts.operationId === undefined || run.operationId === opts.operationId),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map(run => ({
        ...run,
        observations: [...observations.values()]
          .filter(observation => observation.runId === run.id)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map(observation => ({
            ...observation,
            citations: [...(citationsByObservation.get(observation.id) ?? [])],
          })),
      }));
  }

  return { record, listRuns, getRun };
}
