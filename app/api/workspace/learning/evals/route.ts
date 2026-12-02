import { z } from "zod";

import { ANALYTICS_EVENTS, learningEventProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { getLearningEngine } from "@/lib/learning/engine";
import { LearningError } from "@/lib/learning/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

const bodySchema = z.object({
  workspaceId: z.uuid(),
  proposalId: z.uuid(),
  seed: z.number().int(),
  liftTargetPp: z.number().int().min(0).max(100).optional(),
});

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, proposalId, seed, liftTargetPp } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const run = await getLearningEngine().startEval(workspaceId, {
      proposalId,
      seed,
      ...(liftTargetPp !== undefined ? { liftTargetPp } : {}),
    });
    const { analytics, context } = await requestAnalytics();
    analytics?.capture(
      ANALYTICS_EVENTS.evalStarted,
      authorization.userId,
      learningEventProperties({
        workspaceId,
        runId: run.id,
        proposalId,
        totalThreads: run.threads.length,
      }),
      context,
    );
    // Aggregate only: the arm→label mapping and candidates stay server-side.
    return Response.json(
      {
        eval: {
          id: run.id,
          proposalId: run.proposalId,
          seed: run.seed,
          liftTargetPp: run.liftTargetPp,
          status: run.status,
          denominators: { totalThreads: run.threads.length, scoredThreads: 0 },
        },
      },
      { status: 201 },
    );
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