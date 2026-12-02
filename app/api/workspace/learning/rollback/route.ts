import { z } from "zod";

import { ANALYTICS_EVENTS, learningEventProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { getLearningEngine } from "@/lib/learning/engine";
import { LearningError } from "@/lib/learning/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

const bodySchema = z.object({
  workspaceId: z.uuid(),
  community: z.string().trim().min(1).max(60),
});

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, community } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const result = await getLearningEngine().rollback(
      workspaceId,
      community,
      authorization.userId,
    );
    const { analytics, context } = await requestAnalytics();
    analytics?.capture(
      ANALYTICS_EVENTS.skillRolledBack,
      authorization.userId,
      learningEventProperties({
        workspaceId,
        community,
        version: result.active?.version ?? 0,
      }),
      context,
    );
    return Response.json(result);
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