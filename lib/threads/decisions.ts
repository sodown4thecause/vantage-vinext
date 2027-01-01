import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@/lib/db/client";
import { scanPicks, threadDecisions, threads } from "@/lib/db/schema";
import { registerFollowUpWatchAsync } from "@/lib/followup/store";
import { ABSTENTION_GATE_VERSION, SKIP_REASONS } from "@/lib/gate/abstention-gate";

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

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Line-level diff from the previous saved reply (or empty) to the new one. */
export function buildEditDiff(before: string, after: string): string {
  const a = before ? before.split("\n") : [];
  const b = after.split("\n");
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i]![j] = a[i] === b[j] ? 1 + lcs[i + 1]![j + 1]! : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push(` ${a[i]}`);
      i += 1;
      j += 1;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      out.push(`- ${a[i]}`);
      i += 1;
    } else {
      out.push(`+ ${b[j]}`);
      j += 1;
    }
  }
  while (i < a.length) out.push(`- ${a[i++]}`);
  while (j < b.length) out.push(`+ ${b[j++]}`);
  return out.join("\n");
}

/** What a choice writes. Only an edit touches the saved reply, so changing your mind never loses it. */
export async function decisionFields(input: DecisionInput, savedReply: string | null, modelRoute: string) {
  return {
    runId: input.runId,
    action: input.action,
    skipReason: input.action === "skip" ? input.skipReason : null,
    policyVersion: ABSTENTION_GATE_VERSION,
    exemplarIds: [] as string[],
    receiptIds: [] as string[],
    modelRoute,
    updatedAt: new Date(),
    ...(input.action === "edit"
      ? { replyText: input.replyText, draftHash: await sha256Hex(input.replyText), editDiff: buildEditDiff(savedReply ?? "", input.replyText) }
      : {}),
  };
}

/** One row per thread, holding the latest choice. False when this workspace has no such pick. */
export async function saveDecision(workspaceId: string, input: DecisionInput): Promise<boolean> {
  const [pick] = await getDb()
    .select({ id: scanPicks.id, model: scanPicks.model, threadUrl: threads.url })
    .from(scanPicks)
    .innerJoin(threads, and(
      eq(threads.id, scanPicks.threadId),
      eq(threads.workspaceId, scanPicks.workspaceId),
    ))
    .where(and(
      eq(scanPicks.workspaceId, workspaceId),
      eq(scanPicks.runId, input.runId),
      eq(scanPicks.threadId, input.threadId),
    ));
  if (!pick) return false;
  const [existing] = await getDb()
    .select({ replyText: threadDecisions.replyText })
    .from(threadDecisions)
    .where(and(
      eq(threadDecisions.workspaceId, workspaceId),
      eq(threadDecisions.threadId, input.threadId),
    ));
  const choice = await decisionFields(input, existing?.replyText ?? null, pick.model);
  await getDb()
    .insert(threadDecisions)
    .values({ workspaceId, threadId: input.threadId, ...choice })
    .onConflictDoUpdate({ target: [threadDecisions.workspaceId, threadDecisions.threadId], set: choice });
  if (input.action === "use" || input.action === "edit") {
    try {
      // The reply has not been posted yet, so the thread itself is the watch target
      // until a posted-reply permalink is available.
      await registerFollowUpWatchAsync(workspaceId, {
        permalink: pick.threadUrl,
        threadPermalink: pick.threadUrl,
        postedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error("[threads] follow-up registration failed", error instanceof Error ? error.name : "UnknownError");
    }
  }
  return true;
}
