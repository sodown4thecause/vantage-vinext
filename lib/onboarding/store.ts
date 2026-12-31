/**
 * Onboarding progress, one row per workspace. Every query filters workspace_id.
 * The tables are pinned unapplied (drizzle/pending/0022), so readers here treat
 * a missing relation as "not installed".
 */
import { and, eq, inArray, lt, or, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";

import { getMessageStore } from "@/lib/chat/message-store";
import { isProfileComplete } from "@/lib/chat/profile";
import { getProfileStore } from "@/lib/chat/profile-store";
import { getDb } from "@/lib/db/client";
import { aiAnswerChecks, workspaceOnboarding } from "@/lib/db/onboarding-schema";
import { gscQuerySnapshots, threadDecisions, threads, workspaceContext } from "@/lib/db/schema";
import { hasMemorySnapshots } from "@/lib/integrations/google-search-console/sync";
import { memoryBackend } from "@/lib/workspace/access";
import { initialState } from "./flow";
import type { DataAvailability, OnboardingState, ResearchDraft, ResearchStatus } from "./types";

export const RESEARCH_STALE_MS = 5 * 60_000;
export const RESEARCH_RUNS_PER_DAY = 3;
const RUN_KIND = "onboarding_research";

export type OnboardingRecord = OnboardingState & { researchStartedAt: Date | null };
export type OnboardingProgress = Pick<OnboardingState, "step" | "answers" | "completedAt">;

export type OnboardingStore = {
  get(workspaceId: string): Promise<OnboardingRecord | null>;
  /** Writes the founder's progress only, so it cannot overwrite a running research job. */
  save(workspaceId: string, progress: OnboardingProgress, resetResearch: boolean): Promise<void>;
  /** idle or failed to running; a run older than RESEARCH_STALE_MS may be taken over. */
  claimResearch(workspaceId: string, now: Date): Promise<boolean>;
  /** Writes only if this run still holds the claim. */
  finishResearch(workspaceId: string, startedAt: Date, status: ResearchStatus, research: ResearchDraft | null): Promise<void>;
  /** Counts one run against today's allowance (UTC). */
  reserveRun(workspaceId: string): Promise<boolean>;
};

const stale = (startedAt: Date | null, now: Date) => !startedAt || now.getTime() - startedAt.getTime() > RESEARCH_STALE_MS;

export function toState(record: OnboardingRecord, now: Date = new Date()): OnboardingState {
  const { researchStartedAt, ...state } = record;
  // A run that died with its request would otherwise keep the chat waiting.
  return state.researchStatus === "running" && stale(researchStartedAt, now) ? { ...state, researchStatus: "failed" } : state;
}

const memoryRows = new Map<string, OnboardingRecord>();
const memoryRuns = new Map<string, number>();
export function resetMemoryOnboarding(): void {
  memoryRows.clear();
  memoryRuns.clear();
}
const blank = (): OnboardingRecord => ({ ...initialState(), researchStartedAt: null });

export const memoryOnboardingStore: OnboardingStore = {
  async get(workspaceId) {
    const row = memoryRows.get(workspaceId);
    return row ? structuredClone(row) : null;
  },
  async save(workspaceId, progress, resetResearch) {
    memoryRows.set(workspaceId, structuredClone({
      ...(memoryRows.get(workspaceId) ?? blank()),
      ...progress,
      ...(resetResearch ? { researchStatus: "idle" as const, research: null, researchStartedAt: null } : {}),
    }));
  },
  async claimResearch(workspaceId, now) {
    const row = memoryRows.get(workspaceId);
    if (!row || row.researchStatus === "ready" || (row.researchStatus === "running" && !stale(row.researchStartedAt, now))) return false;
    memoryRows.set(workspaceId, { ...row, researchStatus: "running", researchStartedAt: now });
    return true;
  },
  async finishResearch(workspaceId, startedAt, researchStatus, research) {
    const row = memoryRows.get(workspaceId);
    if (row?.researchStatus !== "running" || row.researchStartedAt?.getTime() !== startedAt.getTime()) return;
    memoryRows.set(workspaceId, structuredClone({ ...row, researchStatus, research }));
  },
  async reserveRun(workspaceId) {
    const key = `${workspaceId}:${new Date().toISOString().slice(0, 10)}`;
    const used = memoryRuns.get(key) ?? 0;
    if (used >= RESEARCH_RUNS_PER_DAY) return false;
    memoryRuns.set(key, used + 1);
    return true;
  },
};

const own = (workspaceId: string) => eq(workspaceOnboarding.workspaceId, workspaceId);

export const neonOnboardingStore: OnboardingStore = {
  async get(workspaceId) {
    const [row] = await getDb().select().from(workspaceOnboarding).where(own(workspaceId)).limit(1);
    if (!row) return null;
    return {
      step: row.step,
      answers: row.answers ?? {},
      researchStatus: row.researchStatus,
      research: row.research ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      researchStartedAt: row.researchStartedAt,
    };
  },
  async save(workspaceId, progress, resetResearch) {
    const fields = {
      step: progress.step,
      answers: progress.answers,
      completedAt: progress.completedAt ? new Date(progress.completedAt) : null,
      updatedAt: new Date(),
      ...(resetResearch ? { researchStatus: "idle" as const, research: null, researchStartedAt: null } : {}),
    };
    await getDb().insert(workspaceOnboarding).values({ workspaceId, ...fields })
      .onConflictDoUpdate({ target: workspaceOnboarding.workspaceId, set: fields });
  },
  async claimResearch(workspaceId, now) {
    const rows = await getDb().update(workspaceOnboarding)
      .set({ researchStatus: "running", researchStartedAt: now, updatedAt: now })
      .where(and(own(workspaceId), or(
        inArray(workspaceOnboarding.researchStatus, ["idle", "failed"]),
        and(eq(workspaceOnboarding.researchStatus, "running"), lt(workspaceOnboarding.researchStartedAt, new Date(now.getTime() - RESEARCH_STALE_MS))),
      )))
      .returning({ workspaceId: workspaceOnboarding.workspaceId });
    return rows.length > 0;
  },
  async finishResearch(workspaceId, startedAt, researchStatus, research) {
    await getDb().update(workspaceOnboarding)
      .set({ researchStatus, research, updatedAt: new Date() })
      .where(and(own(workspaceId), eq(workspaceOnboarding.researchStatus, "running"), eq(workspaceOnboarding.researchStartedAt, startedAt)));
  },
  async reserveRun(workspaceId) {
    // The row claim above already lets only one run per workspace reach this.
    const result = await getDb().execute(sql`
      insert into usage_events (workspace_id, kind, meta)
      select ${workspaceId}::uuid, ${RUN_KIND}, '{}'::jsonb
      where (
        select count(*) from usage_events
        where workspace_id = ${workspaceId}::uuid and kind = ${RUN_KIND}
          and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
      ) < ${RESEARCH_RUNS_PER_DAY}
      returning id
    `);
    // neon-http returns { rows }; other Postgres drivers return the array.
    return ((result as { rows?: unknown[] }).rows ?? (result as unknown as unknown[])).length > 0;
  },
};

export const getOnboardingStore = (): OnboardingStore => (memoryBackend() ? memoryOnboardingStore : neonOnboardingStore);

export function isMissingRelation(error: unknown): boolean {
  const dbError = ((error as Error | undefined)?.cause ?? error) as { code?: string; message?: string } | undefined;
  return dbError?.code === "42P01" || /relation .* does not exist/i.test(dbError?.message ?? "");
}

async function unlessMissing<T>(fallback: T, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isMissingRelation(error)) return fallback;
    throw error;
  }
}

export async function getOnboarding(workspaceId: string): Promise<OnboardingState | null> {
  return unlessMissing(null, async () => {
    const record = await getOnboardingStore().get(workspaceId);
    return record ? toState(record) : null;
  });
}

/**
 * The onboarding to show instead of the workspace, or null to carry on as
 * before. Any failure means "carry on": this must never lock a founder out.
 */
export async function onboardingGate(workspaceId: string): Promise<OnboardingState | null> {
  try {
    const record = await getOnboardingStore().get(workspaceId);
    if (record) return record.completedAt ? null : toState(record);
    // The in-memory dev workspace only onboards when asked to.
    if (memoryBackend() && process.env.VANTAGE_ONBOARDING !== "on") return null;
    if (isProfileComplete(await getProfileStore().get(workspaceId))) return null;
    if ((await getMessageStore().list(workspaceId, 1)).length > 0) return null;
    // Scanning already works here, so do not put questions in front of it.
    if (!memoryBackend() && (await unlessMissing(false, () => hasRow(threads, workspaceId)))) return null;
    return initialState();
  } catch (error) {
    if (!isMissingRelation(error)) {
      console.error("[onboarding] gate unavailable", error instanceof Error ? error.name : "UnknownError");
    }
    return null;
  }
}

type TenantTable = PgTable & { workspaceId: AnyPgColumn };

async function hasRow(table: TenantTable, workspaceId: string) {
  return (await getDb().select({ one: sql<number>`1` }).from(table as PgTable).where(eq(table.workspaceId, workspaceId)).limit(1)).length > 0;
}

export async function dataAvailability(workspaceId: string): Promise<DataAvailability> {
  const memory = memoryBackend();
  const exists = (table: TenantTable) =>
    memory ? Promise.resolve(false) : unlessMissing(false, () => hasRow(table, workspaceId));
  const [searchConsole, checks, anyThreads, decisions, proof, competitors] = await Promise.all([
    memory ? Promise.resolve(hasMemorySnapshots(workspaceId)) : exists(gscQuerySnapshots),
    exists(aiAnswerChecks),
    exists(threads),
    exists(threadDecisions),
    getOnboarding(workspaceId).then((state) => Boolean(state?.answers.proof?.trim())),
    unlessMissing(false, async () => {
      if (memory) return Boolean((await getProfileStore().get(workspaceId))?.competitors.length);
      const [row] = await getDb().select({ competitors: workspaceContext.competitors }).from(workspaceContext)
        .where(eq(workspaceContext.workspaceId, workspaceId)).limit(1);
      return Boolean(row?.competitors?.length);
    }),
  ]);
  return { searchConsole, aiAnswerChecks: checks, threads: anyThreads, decisions, proof, competitors };
}
