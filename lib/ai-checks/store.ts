/** Writes ai_answer_checks. Every statement is scoped to one workspace. */
import { eq, sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { aiAnswerChecks } from "@/lib/db/onboarding-schema";
import { isMissingRelation } from "@/lib/onboarding/store";
import { memoryBackend } from "@/lib/workspace/access";

export type AiAnswerRow = Omit<typeof aiAnswerChecks.$inferInsert, "id" | "workspaceId" | "checkedAt">;

export type AiAnswerStore = {
  /** False when the table is not installed. Checked before any money is spent. */
  ready(workspaceId: string): Promise<boolean>;
  insert(workspaceId: string, row: AiAnswerRow): Promise<void>;
};

export function createMemoryAiAnswerStore() {
  const rows: (AiAnswerRow & { workspaceId: string })[] = [];
  return {
    rows,
    async ready(_workspaceId: string) {
      return true;
    },
    async insert(workspaceId: string, row: AiAnswerRow) {
      rows.push({ ...row, workspaceId });
    },
  };
}

const memoryAiAnswerStore = createMemoryAiAnswerStore();

const neonAiAnswerStore: AiAnswerStore = {
  async ready(workspaceId) {
    try {
      await getDb().select({ one: sql<number>`1` }).from(aiAnswerChecks)
        .where(eq(aiAnswerChecks.workspaceId, workspaceId)).limit(1);
      return true;
    } catch (error) {
      if (isMissingRelation(error)) return false;
      throw error;
    }
  },
  async insert(workspaceId, row) {
    await getDb().insert(aiAnswerChecks).values({ ...row, workspaceId });
  },
};

export const getAiAnswerStore = (): AiAnswerStore => (memoryBackend() ? memoryAiAnswerStore : neonAiAnswerStore);
