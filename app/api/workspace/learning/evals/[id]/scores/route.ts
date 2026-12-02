import { z } from "zod";

import { ANALYTICS_EVENTS, learningEventProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { getLearningEngine } from "@/lib/learning/engine";
import { BLIND_LABELS, LearningError } from "@/lib/learning/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

type ItemContext = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  workspaceId: z.uuid(),
  community: z.string().trim().min(1).max(60),
  threadId: z.string().trim().min(1).max(200),
  preferred: z.enum([...BLIND_LABELS, "none"]),
  criticalCitation: z.array(z.enum(BLIND_LABELS)).max(3).optional(),
  criticalPolicy: z.array(z.enum(BLIND_LABELS)).max(3).optional(),
});

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: ItemContext): Promise<Response> {
  const { id } = await ctx.params;
  const parsedId = z.uuid().safeParse(id);
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsedId.success || !parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, ...input } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const run = await getLearningEngine().score(workspaceId, parsedId.data, {
      ...input,
      actor: authorization.userId,
    });
    const { analytics, context } = await requestAnalytics();
    analytics?.capture(
      ANALYTICS_EVENTS.evalScored,
      authorization.userId,
      learningEventProperties({
        workspaceId,
        runId: run.id,
        scoredThreads: run.scores.length,
        totalThreads: run.threads.length,
      }),
      context,
    );
    return Response.json({
      scored: true,
      denominators: { totalThreads: run.threads.length, scoredThreads: run.scores.length },
    });
  } catch (error) {
    if (error instanceof LearningError) {
      if (error.code === "not_found") {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      if (error.code === "conflict") {
        return Response.json({ error: "conflict" }, { status: 409 });
      }
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}