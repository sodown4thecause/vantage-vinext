import { z } from "zod";

import { getLearningEngine } from "@/lib/learning/engine";
import { LearningError } from "@/lib/learning/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

type ItemContext = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

/** Masked candidates for one frozen thread: labels and text, never arm ids. */
export async function GET(req: Request, ctx: ItemContext): Promise<Response> {
  const { id } = await ctx.params;
  const parsedId = z.uuid().safeParse(id);
  const params = new URL(req.url).searchParams;
  const workspaceId = z.uuid().safeParse(params.get("workspaceId"));
  const community = params.get("community")?.trim();
  const threadId = params.get("threadId")?.trim();
  if (!parsedId.success || !workspaceId.success || !community || !threadId) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  try {
    const authorization = await authorizeWorkspace(workspaceId.data, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const blind = await getLearningEngine().blindCards(
      workspaceId.data,
      parsedId.data,
      community,
      threadId,
    );
    return Response.json(blind);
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