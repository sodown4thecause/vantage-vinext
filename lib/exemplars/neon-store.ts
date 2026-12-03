import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { exemplars, type Exemplar } from "@/lib/db/schema";
import {
  createExemplarView, DuplicatePermalinkError, eligibleForLearning, exemplarMetrics,
  type ExemplarStore,
} from "./store";
import { canonicalizePermalink, type ExemplarStatus, type ExemplarView } from "./types";

function toView(row: Exemplar): ExemplarView {
  return {
    id: row.id,
    source: {
      community: row.community,
      threadId: row.threadId,
      permalink: row.canonicalPermalink,
      postedAt: row.postedAt.toISOString(),
    },
    excerpt: row.excerpt,
    judgment: row.judgment,
    why: row.why,
    tags: row.tags,
    consent: row.consent,
    policyVersion: row.policyVersion,
    weakerExcerpt: row.weakerExcerpt,
    approvedDraftDiff: row.approvedDraftDiff,
    ...(row.skipReason && { skipReason: row.skipReason }),
    ...(row.targetStage && { targetStage: row.targetStage }),
    status: row.status,
    split: row.split,
    createdAt: row.createdAt.toISOString(),
  };
}

function workspaceExemplar(workspaceId: string, id: string) {
  return and(eq(exemplars.workspaceId, workspaceId), eq(exemplars.id, id));
}

async function list(workspaceId: string): Promise<ExemplarView[]> {
  const rows = await getDb().select().from(exemplars)
    .where(eq(exemplars.workspaceId, workspaceId))
    .orderBy(desc(exemplars.createdAt), desc(exemplars.id));
  return rows.map(toView);
}

async function setStatus(workspaceId: string, id: string, status: ExemplarStatus): Promise<ExemplarView | null> {
  const [row] = await getDb().update(exemplars).set({ status })
    .where(workspaceExemplar(workspaceId, id)).returning();
  return row ? toView(row) : null;
}

export const neonExemplarStore: ExemplarStore = {
  list,

  async get(workspaceId, id) {
    const [row] = await getDb().select().from(exemplars).where(workspaceExemplar(workspaceId, id));
    return row ? toView(row) : null;
  },

  async save(workspaceId, input) {
    const canonicalPermalink = canonicalizePermalink(input.source.permalink);
    const { source, createdAt, ...fields } = createExemplarView(input, canonicalPermalink);
    try {
      const [row] = await getDb().insert(exemplars).values({
        ...fields,
        workspaceId,
        community: source.community,
        threadId: source.threadId,
        permalink: input.source.permalink,
        canonicalPermalink,
        postedAt: new Date(source.postedAt),
        createdAt: new Date(createdAt),
      }).returning();
      if (!row) throw new Error("Exemplar insert returned no row");
      return toView(row);
    } catch (error) {
      const dbError = ((error as Error | undefined)?.cause ?? error) as
        { code?: string; constraint?: string } | undefined;
      if (dbError?.code === "23505" &&
          (dbError.constraint === undefined || dbError.constraint === "exemplars_workspace_permalink_uidx")) {
        throw new DuplicatePermalinkError(canonicalPermalink);
      }
      throw error;
    }
  },

  exclude(workspaceId, id) {
    return setStatus(workspaceId, id, "excluded");
  },

  restore(workspaceId, id) {
    return setStatus(workspaceId, id, "saved");
  },

  async delete(workspaceId, id) {
    const rows = await getDb().delete(exemplars).where(workspaceExemplar(workspaceId, id))
      .returning({ id: exemplars.id });
    return rows.length > 0;
  },

  async learning(workspaceId) {
    return (await list(workspaceId)).filter(eligibleForLearning);
  },

  async metrics(workspaceId) {
    return exemplarMetrics(await list(workspaceId));
  },
};
