import { memoryBackend } from "@/lib/workspace/backend";
import { neonExemplarStore } from "./neon-store";
import { embedExemplarIfConfigured, exemplarEmbeddingText } from "./embedding";
import { isSkipReason } from "../gate/abstention-gate";
import {
  canonicalizePermalink,
  type ExemplarMetrics,
  type ExemplarSplit,
  type ExemplarView,
  type SaveExemplarInput,
} from "./types";

// The canonicalizer lives in the dependency-free contract module (types.ts)
// so downstream #90 / eval suites reuse one implementation; re-exported here
// to keep the original import path working.
export { canonicalizePermalink };

/**
 * Workspace-scoped exemplar store (issue #89).
 *
 * Isolation: every operation takes workspaceId and keys the store by it; no
 * path reads or writes another workspace's exemplars. Dedup: one exemplar per
 * canonical permalink per workspace. Split: a pure function of community +
 * thread, so every comment of a thread lands on one train/holdout side
 * regardless of its postedAt — zero leakage by thread, time or community.
 */

export class DuplicatePermalinkError extends Error {
  constructor(canonicalPermalink: string) {
    super(`exemplar already saved for ${canonicalPermalink}`);
    this.name = "DuplicatePermalinkError";
  }
}

/**
 * FNV-1a over community+thread only; time is deliberately not an input.
 * Pinned split contract: see ExemplarSplit in ./types.ts — do not reseed.
 */
export function splitForThread(community: string, threadId: string): ExemplarSplit {
  let hash = 0x811c9dc5;
  const key = `${community}\u0000${threadId}`;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 4 === 0 ? "holdout" : "train";
}

/** The opt-in gate: only explicitly eligible examples reach learning. */
export function eligibleForLearning(view: ExemplarView): boolean {
  return (
    view.status === "saved" &&
    view.consent.consentToStore === true &&
    view.consent.useForLearning === true &&
    view.why.trim().length > 0
  );
}

export interface ExemplarStore {
  list(workspaceId: string): Promise<ExemplarView[]>;
  get(workspaceId: string, id: string): Promise<ExemplarView | null>;
  save(workspaceId: string, input: SaveExemplarInput): Promise<ExemplarView>;
  exclude(workspaceId: string, id: string): Promise<ExemplarView | null>;
  restore(workspaceId: string, id: string): Promise<ExemplarView | null>;
  delete(workspaceId: string, id: string): Promise<boolean>;
  /** Eligible-only export: the learning gate applied server-side. */
  learning(workspaceId: string): Promise<ExemplarView[]>;
  metrics(workspaceId: string): Promise<ExemplarMetrics>;
}

const exemplars = new Map<string, ExemplarView[]>();
const exemplarEmbeddings = new Map<string, number[]>();

function embeddingKey(workspaceId: string, id: string): string {
  return `${workspaceId}\u0000${id}`;
}

/** Test/helper seam for memory-mode embeddings. */
export function setMemoryExemplarEmbedding(
  workspaceId: string,
  id: string,
  embedding: number[] | null,
): void {
  const key = embeddingKey(workspaceId, id);
  if (embedding) exemplarEmbeddings.set(key, embedding.slice());
  else exemplarEmbeddings.delete(key);
}

export function getMemoryExemplarEmbeddings(
  workspaceId: string,
): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const prefix = `${workspaceId}\u0000`;
  for (const [key, value] of exemplarEmbeddings) {
    if (!key.startsWith(prefix)) continue;
    out.set(key.slice(prefix.length), value.slice());
  }
  return out;
}

export function resetExemplarMemoryStore(): void {
  exemplars.clear();
  exemplarEmbeddings.clear();
}

function rows(workspaceId: string): ExemplarView[] {
  return exemplars.get(workspaceId) ?? [];
}

function setStatus(
  workspaceId: string,
  id: string,
  status: ExemplarView["status"],
): ExemplarView | null {
  const list = rows(workspaceId);
  const index = list.findIndex((view) => view.id === id);
  if (index === -1) return null;
  const updated: ExemplarView = { ...list[index]!, status };
  exemplars.set(
    workspaceId,
    list.map((view, i) => (i === index ? updated : view)),
  );
  return structuredClone(updated);
}

/** Aggregate counts only; no excerpt, why, permalink or diff text escapes. */
export function exemplarMetrics(views: ExemplarView[]): ExemplarMetrics {
  const metrics: ExemplarMetrics = {
    total: views.length,
    saved: 0,
    excluded: 0,
    eligible: 0,
    byJudgment: { preferred: 0, no_reply: 0 },
    bySplit: { train: 0, holdout: 0 },
    // Null-prototype: a community named "__proto__" must count as an own key,
    // never hit Object.prototype's setter.
    byCommunity: Object.create(null) as Record<string, number>,
    byMonth: {},
  };
  for (const view of views) {
    if (view.status === "saved") metrics.saved += 1;
    else metrics.excluded += 1;
    if (eligibleForLearning(view)) metrics.eligible += 1;
    metrics.byJudgment[view.judgment] += 1;
    metrics.bySplit[view.split] += 1;
    metrics.byCommunity[view.source.community] =
      (metrics.byCommunity[view.source.community] ?? 0) + 1;
    const month = view.source.postedAt.slice(0, 7);
    metrics.byMonth[month] = (metrics.byMonth[month] ?? 0) + 1;
  }
  return metrics;
}

export function createExemplarView(input: SaveExemplarInput, canonical: string): ExemplarView {
  // Build the view from named fields only: untrusted extras (upvotes,
  // score, "quality") can never enter the store or the learning gate.
  return {
    id: crypto.randomUUID(),
    source: {
      community: input.source.community,
      threadId: input.source.threadId,
      permalink: canonical,
      postedAt: input.source.postedAt,
    },
    excerpt: input.excerpt,
    judgment: input.judgment,
    why: input.why,
    tags: input.tags.slice(),
    consent: {
      consentToStore: true,
      useForLearning: input.consent.useForLearning,
    },
    policyVersion: input.policyVersion,
    weakerExcerpt: input.weakerExcerpt ?? null,
    approvedDraftDiff: input.approvedDraftDiff
      ? structuredClone(input.approvedDraftDiff)
      : null,
    // Slice 2 vocabulary: named, validated fields only — invalid values
    // from untrusted callers are dropped, never stored.
    ...(isSkipReason(input.skipReason) ? { skipReason: input.skipReason } : {}),
    ...(input.targetStage === "gate" || input.targetStage === "brief"
      ? { targetStage: input.targetStage }
      : {}),
    status: "saved",
    split: splitForThread(input.source.community, input.source.threadId),
    createdAt: new Date().toISOString(),
  };
}

export const memoryExemplarStore: ExemplarStore = {
  // Every read/write returns structuredClone copies: callers must never hold
  // a live reference into the Map, so outside mutation cannot corrupt records.
  async list(workspaceId) {
    return structuredClone(rows(workspaceId));
  },

  async get(workspaceId, id) {
    const view = rows(workspaceId).find((v) => v.id === id);
    return view ? structuredClone(view) : null;
  },

  async save(workspaceId, input) {
    const canonical = canonicalizePermalink(input.source.permalink);
    if (rows(workspaceId).some((view) => view.source.permalink === canonical)) {
      throw new DuplicatePermalinkError(canonical);
    }
    const view = createExemplarView(input, canonical);
    exemplars.set(workspaceId, [view, ...rows(workspaceId)]);
    if (eligibleForLearning(view)) {
      const embedding = await embedExemplarIfConfigured(
        exemplarEmbeddingText(view),
        undefined,
        workspaceId,
      );
      if (embedding) setMemoryExemplarEmbedding(workspaceId, view.id, embedding);
    }
    return structuredClone(view);
  },

  async exclude(workspaceId, id) {
    return setStatus(workspaceId, id, "excluded");
  },

  async restore(workspaceId, id) {
    return setStatus(workspaceId, id, "saved");
  },

  async delete(workspaceId, id) {
    const list = rows(workspaceId);
    const next = list.filter((view) => view.id !== id);
    if (next.length === list.length) return false;
    exemplars.set(workspaceId, next);
    setMemoryExemplarEmbedding(workspaceId, id, null);
    return true;
  },

  async learning(workspaceId) {
    return structuredClone(rows(workspaceId).filter(eligibleForLearning));
  },

  async metrics(workspaceId) {
    return exemplarMetrics(rows(workspaceId));
  },
};

export function getExemplarStore(): ExemplarStore {
  return memoryBackend() ? memoryExemplarStore : neonExemplarStore;
}
