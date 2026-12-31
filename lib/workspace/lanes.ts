/**
 * Canonical workspace lane identity: saved artifacts, the console nav and the
 * lane placeholders all read this map, so adding or renaming a lane is one edit.
 */
export const SAVED_ARTIFACT_LANES = ["gtm", "seo", "geo", "content"] as const;
export type SavedArtifactLane = (typeof SAVED_ARTIFACT_LANES)[number];

export const LANE_LABELS: Record<SavedArtifactLane, string> = {
  gtm: "GTM",
  seo: "SEO",
  geo: "GEO",
  content: "Content",
};

export type WorkspaceLaneEntry = {
  /** The inbox is a page in the nav, not a lane that saves artifacts. */
  key: SavedArtifactLane | "inbox";
  label: string;
  path: string;
};

export const WORKSPACE_LANES: readonly WorkspaceLaneEntry[] = [
  { key: "gtm", label: LANE_LABELS.gtm, path: "/workspace" },
  { key: "inbox", label: "Inbox", path: "/workspace/inbox" },
  { key: "seo", label: LANE_LABELS.seo, path: "/workspace/seo" },
  { key: "geo", label: LANE_LABELS.geo, path: "/workspace/geo" },
  { key: "content", label: LANE_LABELS.content, path: "/workspace/content" },
];

export type WorkspaceLane = WorkspaceLaneEntry["key"];
