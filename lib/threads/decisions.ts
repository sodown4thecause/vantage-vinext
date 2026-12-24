import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@/lib/db/client";
import { scanPicks, threadDecisions } from "@/lib/db/schema";
import { SKIP_REASONS } from "@/lib/gate/abstention-gate";

/** The founder's choice on a picked thread (issue #180). Recording only: posting stays manual. */
const target = { workspaceId: z.uuid(), threadId: z.uuid(), runId: z.uuid() };

export const decisionSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...target, action: z.literal("use") }),
  // A good thread this founder would not answer: kept apart from "use" so evals measure "would I reply".
  z.strictObject({ ...target, action: z.literal("not_for_me") }),
  z.strictObject({ ...target, action: z.literal("edit"), replyText: z.string().trim().min(1).max(10_000) }),
  z.strictObject({ ...target, action: z.literal("skip"), skipReason: z.enum(SKIP_REASONS) }),
]);
export type DecisionInput = z.infer<typeof decisionSchema>;

/** One row per thread, holding the latest choice. False when this workspace has no such pick. */
export async function saveDecision(workspaceId: string, input: DecisionInput): Promise<boolean> {
  const [pick] = await getDb()
    .select({ id: scanPicks.id })
    .from(scanPicks)
    .where(and(
      eq(scanPicks.workspaceId, workspaceId),
      eq(scanPicks.runId, input.runId),
      eq(scanPicks.threadId, input.threadId),
    ));
  if (!pick) return false;
  const choice = {
    runId: input.runId,
    action: input.action,
    skipReason: input.action === "skip" ? input.skipReason : null,
    replyText: input.action === "edit" ? input.replyText : null,
    updatedAt: new Date(),
  };
  await getDb()
    .insert(threadDecisions)
    .values({ workspaceId, threadId: input.threadId, ...choice })
    .onConflictDoUpdate({ target: [threadDecisions.workspaceId, threadDecisions.threadId], set: choice });
  return true;
}
