import type { Block } from "./blocks";

/** Ported from the baseline (lib/workspace/saved-artifact-types.ts @71c667a). */
export const SAVED_ARTIFACT_LANES = ["gtm", "seo", "geo", "content"] as const;
export type SavedArtifactLane = (typeof SAVED_ARTIFACT_LANES)[number];

export const LANE_LABELS: Record<SavedArtifactLane, string> = {
  gtm: "GTM",
  seo: "SEO",
  geo: "GEO",
  content: "Content",
};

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

