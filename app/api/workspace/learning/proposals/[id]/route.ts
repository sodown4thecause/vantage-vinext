import { z } from "zod";

import { ANALYTICS_EVENTS, learningEventProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { getLearningEngine } from "@/lib/learning/engine";
import { LearningError } from "@/lib/learning/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

type ItemContext = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  workspaceId: z.uuid(),
  action: z.enum(["approve", "reject", "promote"]),
});

export const dynamic = "force-dynamic";

export async function PATCH(req: Request, ctx: ItemContext): Promise<Response> {
  const { id } = await ctx.params;
  const parsedId = z.uuid().safeParse(id);
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsedId.success || !parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, action } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const engine = getLearningEngine();
    const proposal =
      action === "promote"
        ? await engine.promote(workspaceId, parsedId.data, authorization.userId)
        : await engine.decide(
            workspaceId,
            parsedId.data,
            action === "approve" ? "approve" : "reject",
            authorization.userId,
          );
    const { analytics, context } = await requestAnalytics();
    analytics?.capture(
      action === "promote" ? ANALYTICS_EVENTS.skillPromoted : ANALYTICS_EVENTS.skillDecided,
      authorization.userId,
      action === "promote"
        ? learningEventProperties({
            workspaceId,
            proposalId: proposal.id,
            community: proposal.community,
            version: proposal.version,
          })
        : learningEventProperties({ workspaceId, proposalId: proposal.id, decision: action }),
      context,
    );
    return Response.json({ proposal });
  } catch (error) {
    if (error instanceof LearningError) {
      if (error.code === "not_found") {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      if (error.code === "conflict") {
        return Response.json({ error: "conflict" }, { status: 409 });
      }
      if (error.code === "gate_failed") {
        return Response.json({ error: "gate_failed", reasons: error.reasons }, { status: 409 });
      }
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}