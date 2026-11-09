import { MAX_SAVED_ARTIFACTS } from "./artifacts";
import type {
  ArtifactsService,
  CreateArtifactInput,
  SavedArtifactView,
} from "./artifacts";
import { parseBlocks } from "./blocks";

/**
 * In-memory saved-items store, selected only by VANTAGE_BACKEND=memory.
 *
 * shortcut: single-process Map, no persistence, insertion-order clock;
 * upgrade in Slice 3 by implementing ArtifactsService over Neon.
 */
const artifacts = new Map<string, SavedArtifactView[]>();
let clock = 0;

export function resetMemoryStores(): void {
  artifacts.clear();
  clock = 0;
}

function nextTimestamp(): string {
  clock += 1;
  return new Date(Date.UTC(2026, 0, 1) + clock * 1000).toISOString();
}

export function createArtifact(
  workspaceId: string,
  input: CreateArtifactInput,
): SavedArtifactView {
  const list = artifacts.get(workspaceId) ?? [];
  const view: SavedArtifactView = {
    id: crypto.randomUUID(),
    lane: input.lane,
    title: input.title,
    blocks: parseBlocks(input.blocks),
    createdAt: nextTimestamp(),
  };
  artifacts.set(workspaceId, [view, ...list]);
  return view;
}

export function deleteArtifact(workspaceId: string, id: string): boolean {
  const list = artifacts.get(workspaceId) ?? [];
  const next = list.filter((item) => item.id !== id);
  if (next.length === list.length) return false;
  artifacts.set(workspaceId, next);
  return true;
}

export const memoryArtifactsService: ArtifactsService = {
  async list(workspaceId) {
    return (artifacts.get(workspaceId) ?? []).slice(0, MAX_SAVED_ARTIFACTS);
  },
  async count(workspaceId) {
    return artifacts.get(workspaceId)?.length ?? 0;
  },
  async create(workspaceId, input) {
    return createArtifact(workspaceId, input);
  },
  async delete(workspaceId, id) {
    return deleteArtifact(workspaceId, id);
  },
};

