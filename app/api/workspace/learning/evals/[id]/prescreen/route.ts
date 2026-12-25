import { z } from "zod";

import { getLearningEngine } from "@/lib/learning/engine";
import { LearningError } from "@/lib/learning/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

type ItemContext = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

/**
 * Learning loop #198: the pairwise model pre-screen for an eval run.
 * Exposes per-thread stability and the human review order (unstable or
 * disagreeing threads first). Candidate text and human scores are not here.
 */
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
    const run = await getLearningEngine().getEval(workspaceId.data, parsedId.data);
    if (!run) return Response.json({ error: "not_found" }, { status: 404 });
    if (!run.preScreen) return Response.json({ preScreen: null });
    const { threshold, reviewOrder, threads } = run.preScreen;
    return Response.json({
      preScreen: {
        threshold,
        reviewOrder,
        threads: Object.fromEntries(
          Object.entries(threads).map(([key, thread]) => [
            key,
            {
              stable: thread.stable,
              needsHumanFirst: thread.needsHumanFirst,
              pairs: thread.pairs.map((pair) => ({
                arms: pair.arms,
                agreed: pair.agreed,
                stable: pair.stable,
                winner: pair.winner,
              })),
            },
          ]),
        ),
      },
    });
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
