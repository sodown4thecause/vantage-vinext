import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { exemplars, type Exemplar } from "@/lib/db/schema";
import {
  embedExemplarIfConfigured,
  exemplarEmbeddingText,
} from "./embedding";
import type { ContrastTarget } from "./retrieval";
import type { ExemplarTargetStage } from "./types";
import {
  createExemplarView, DuplicatePermalinkError, eligibleForLearning, exemplarMetrics,
  type ExemplarStore,
} from "./store";
import { canonicalizePermalink, type ExemplarStatus, type ExemplarView } from "./types";

type ExemplarRow = Omit<Exemplar, "embedding">;

const exemplarColumns = {
  id: exemplars.id,
  workspaceId: exemplars.workspaceId,
  community: exemplars.community,
  threadId: exemplars.threadId,
  permalink: exemplars.permalink,
  canonicalPermalink: exemplars.canonicalPermalink,
  postedAt: exemplars.postedAt,
  excerpt: exemplars.excerpt,
  judgment: exemplars.judgment,
  why: exemplars.why,
  tags: exemplars.tags,
  consent: exemplars.consent,
  policyVersion: exemplars.policyVersion,
  weakerExcerpt: exemplars.weakerExcerpt,
  approvedDraftDiff: exemplars.approvedDraftDiff,
  skipReason: exemplars.skipReason,
  targetStage: exemplars.targetStage,
  status: exemplars.status,
  split: exemplars.split,
  createdAt: exemplars.createdAt,
};

function toView(row: ExemplarRow): ExemplarView {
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
  const rows = await getDb().select(exemplarColumns).from(exemplars)
    .where(eq(exemplars.workspaceId, workspaceId))
    .orderBy(desc(exemplars.createdAt), desc(exemplars.id));
  return rows.map(toView);
}

async function setStatus(workspaceId: string, id: string, status: ExemplarStatus): Promise<ExemplarView | null> {
  const [row] = await getDb().update(exemplars).set({ status })
    .where(workspaceExemplar(workspaceId, id)).returning(exemplarColumns);
  return row ? toView(row) : null;
}

function isMissingEmbeddingSchema(error: unknown): boolean {
  const dbError = ((error as Error | undefined)?.cause ?? error) as
    | { code?: string; message?: string }
    | undefined;
  if (
    dbError?.code === "42703" ||
    dbError?.code === "42704" ||
    dbError?.code === "42883" ||
    dbError?.code === "42P01" ||
    dbError?.code === "0A000"
  ) {
    return true;
  }
  return /42703|42704|42883|42P01|does not exist|type "halfvec"|operator does not exist/i.test(
    dbError?.message ?? "",
  );
}

async function persistEmbedding(
  workspaceId: string,
  id: string,
  view: ExemplarView,
): Promise<void> {
  if (!eligibleForLearning(view)) return;
  const vector = await embedExemplarIfConfigured(
    exemplarEmbeddingText(view),
    undefined,
    workspaceId,
  );
  if (!vector) return;
  const literal = `[${vector.join(",")}]`;
  try {
    await getDb().execute(sql`
      update exemplars
         set embedding = ${literal}::halfvec
       where workspace_id = ${workspaceId}::uuid
         and id = ${id}::uuid
    `);
  } catch (error) {
    // Embedding persistence is best-effort; pending migration 0017 or a
    // transient write failure must not fail the already-committed exemplar.
    if (!isMissingEmbeddingSchema(error)) {
      console.error(
        "[exemplars] embedding write failed",
        error instanceof Error ? error.name : "UnknownError",
      );
    }
  }
}

export const neonExemplarStore: ExemplarStore = {
  list,

  async get(workspaceId, id) {
    const [row] = await getDb().select(exemplarColumns).from(exemplars).where(workspaceExemplar(workspaceId, id));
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
      }).returning(exemplarColumns);
      if (!row) throw new Error("Exemplar insert returned no row");
      const view = toView(row);
      await persistEmbedding(workspaceId, view.id, view);
      return view;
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

type HybridRow = { id: string; score?: number };

function rowsOf(result: unknown): HybridRow[] {
  const value = result as { rows?: HybridRow[] } | HybridRow[];
  return Array.isArray(value) ? value : (value.rows ?? []);
}

/**
 * Postgres hybrid retrieval (vector + full text, RRF-fused, community bonus,
 * k <= 2) following neondatabase/examples with-hybrid-search-api. Returns null
 * when the pending embedding column/index is absent so callers fall back to
 * Jaccard; holdout, excluded, opt-out and wrong-stage rows are filtered in SQL.
 */
export async function retrieveNeonHybridExemplars(
  workspaceId: string,
  target: ContrastTarget,
  options: {
    k?: 1 | 2;
    stage?: ExemplarTargetStage;
    targetEmbedding: number[];
  },
): Promise<ExemplarView[] | null> {
  const k = Math.max(0, Math.min(options.k ?? 2, 2));
  if (k === 0) return [];
  const stage = options.stage ?? "brief";
  const queryText = [target.title, target.text, ...(target.tags ?? [])]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(" ")
    .trim();
  const vector = `[${options.targetEmbedding.join(",")}]`;
  const stageFilter =
    stage === "gate"
      ? sql`e.target_stage = 'gate'`
      : sql`e.target_stage is distinct from 'gate' and e.judgment <> 'no_reply' and length(trim(e.excerpt)) > 0`;
  try {
    const result = await getDb().execute(sql`
      with base as (
        select e.id,
               e.created_at,
               case when lower(e.community) = lower(${target.community}) then 2.0 else 0.0 end as community_bonus,
               1 - (e.embedding <=> ${vector}::halfvec) as vector_score,
               ts_rank(
                 to_tsvector('english', coalesce(e.excerpt, '') || ' ' || coalesce(e.why, ''))
                   || jsonb_to_tsvector('english', e.tags, '["string"]'),
                 plainto_tsquery('english', ${queryText})
               ) as lexical_score
          from exemplars e
         where e.workspace_id = ${workspaceId}::uuid
           and e.split = 'train'
           and e.status = 'saved'
           and (e.consent->>'consentToStore')::boolean = true
           and (e.consent->>'useForLearning')::boolean = true
           and length(trim(e.why)) > 0
           and e.embedding is not null
           and ${stageFilter}
      ),
      ranked as (
        select id, created_at, community_bonus, vector_score, lexical_score,
               row_number() over (order by vector_score desc) as v_rank,
               row_number() over (order by lexical_score desc) as l_rank
          from base
      )
      select id,
             (community_bonus
              + coalesce(1.0 / (60 + v_rank), 0)
              + coalesce(1.0 / (60 + l_rank), 0))::float8 as score
        from ranked
       where vector_score > 0 or lexical_score > 0
       order by score desc, created_at asc, id asc
       limit ${k}
    `);
    const rows = rowsOf(result);
    if (!rows.length) return null;
    const selected = await getDb()
      .select(exemplarColumns)
      .from(exemplars)
      .where(
        and(
          eq(exemplars.workspaceId, workspaceId),
          inArray(
            exemplars.id,
            rows.map((row) => row.id),
          ),
        ),
      );
    const byId = new Map(selected.map((row) => [row.id, toView(row)]));
    return rows
      .map((row) => byId.get(row.id))
      .filter((view): view is ExemplarView => Boolean(view))
      .map((view) => structuredClone(view));
  } catch (error) {
    if (isMissingEmbeddingSchema(error)) return null;
    throw error;
  }
}
