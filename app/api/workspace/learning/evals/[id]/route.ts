import { z } from "zod";

import { getLearningEngine } from "@/lib/learning/engine";
import {
  LearningError,
  type EvalProgress,
  type EvalSummary,
} from "@/lib/learning/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

type ItemContext = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: ItemContext): Promise<Response> {
  const { id } = await ctx.params;
  const parsedId = z.uuid().safeParse(id);
  const workspaceId = z
    .uuid()
    .safeParse(new URL(req.url).searchParams.get("workspaceId"));
  if (!parsedId.success || !workspaceId.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  try {
    const authorization = await authorizeWorkspace(workspaceId.data, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const summary = await getLearningEngine().summary(workspaceId.data, parsedId.data);
    // Blind review: while any frozen holdout thread is unscored, arm-attributed
    // preferences, lift, seed and the gate stay server-side — progress only.
    const body: EvalSummary | EvalProgress =
      summary.denominators.scoredThreads < summary.denominators.totalThreads
        ? {
            runId: summary.runId,
            proposalId: summary.proposalId,
            status: summary.status,
            community: summary.community,
            denominators: summary.denominators,
          }
        : summary;
    return Response.json({ summary: body });
  } catch (error) {
    if (error instanceof LearningError) {
      if (error.code === "not_found") {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}