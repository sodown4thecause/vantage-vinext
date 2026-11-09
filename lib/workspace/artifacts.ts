import type { Block } from "./blocks";
import type { SavedArtifactLane } from "./lanes";

/** Lane identity lives in ./lanes so nav, labels and artifacts share one map. */
export { SAVED_ARTIFACT_LANES, LANE_LABELS } from "./lanes";
export type { SavedArtifactLane };

/** Baseline cap (lib/workspace/saved-artifacts.ts @71c667a). */
export const MAX_SAVED_ARTIFACTS = 200;

export type SavedArtifactView = {
  id: string;
  lane: SavedArtifactLane;
  title: string;
  blocks: Block[];
  createdAt: string;
};

export type CreateArtifactInput = {
  lane: SavedArtifactLane;
  title: string;
  blocks: Block[];
};

/** The data edge for saved items; Slice 3 implements it over Neon. */
export interface ArtifactsService {
  list(workspaceId: string): Promise<SavedArtifactView[]>;
  count(workspaceId: string): Promise<number>;
  create(workspaceId: string, input: CreateArtifactInput): Promise<SavedArtifactView>;
  delete(workspaceId: string, id: string): Promise<boolean>;
}

