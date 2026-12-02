import { z } from "zod";

import { getExemplarStore } from "@/lib/exemplars/store";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

/**
 * Workspace export. Default: every exemplar with its status, so exclusions and
 * opt-outs stay visible to the owner. scope=learning applies the eligibility
 * gate server-side; only explicitly opted-in examples reach learning.
 */
export async function GET(req: Request): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const workspaceId = z.uuid().safeParse(params.get("workspaceId"));
  const scope = z.enum(["all", "learning"]).safeParse(params.get("scope") ?? "all");
  if (!workspaceId.success || !scope.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  try {
    const authorization = await authorizeWorkspace(workspaceId.data, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const store = getExemplarStore();
    const exemplars =
      scope.data === "learning"
        ? await store.learning(workspaceId.data)
        : await store.list(workspaceId.data);
    return Response.json({ exemplars });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
