import { and, count, desc, eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { savedArtifacts } from "@/lib/db/schema";
import type {
  ArtifactsService,
  CreateArtifactInput,
  SavedArtifactLane,
  SavedArtifactView,
} from "./artifacts";
import { parseBlocks } from "./blocks";

/**
 * Saved items over Neon. Every statement filters `workspace_id`; there is no
 * path that reads or writes an artifact without it.
 */
function toView(row: typeof savedArtifacts.$inferSelect): SavedArtifactView {
  return {
    id: row.id,
    lane: row.lane as SavedArtifactLane,
    title: row.title,
    blocks: parseBlocks(row.blocks),
    createdAt: row.createdAt.toISOString(),
  };
}

export const neonArtifactsService: ArtifactsService = {
  async list(workspaceId: string): Promise<SavedArtifactView[]> {
    const rows = await getDb()
      .select()
      .from(savedArtifacts)
      .where(eq(savedArtifacts.workspaceId, workspaceId))
      .orderBy(desc(savedArtifacts.createdAt));
    return rows.map(toView);
  },

  async count(workspaceId: string): Promise<number> {
    const [row] = await getDb()
      .select({ value: count() })
      .from(savedArtifacts)
      .where(eq(savedArtifacts.workspaceId, workspaceId));
    return Number(row?.value ?? 0);
  },

  async create(
    workspaceId: string,
    input: CreateArtifactInput,
  ): Promise<SavedArtifactView> {
    const [row] = await getDb()
      .insert(savedArtifacts)
      .values({
        workspaceId,
        lane: input.lane,
        title: input.title,
        blocks: parseBlocks(input.blocks),
      })
      .returning();
    if (!row) throw new Error("artifact insert returned no row");
    return toView(row);
  },

  async delete(workspaceId: string, id: string): Promise<boolean> {
    const rows = await getDb()
      .delete(savedArtifacts)
      .where(
        and(
          eq(savedArtifacts.workspaceId, workspaceId),
          eq(savedArtifacts.id, id),
        ),
      )
      .returning({ id: savedArtifacts.id });
    return rows.length > 0;
  },
};
