import { z } from "zod";

import { loadSuggestedPrompts } from "@/lib/prompts/load";
import { authorizeWorkspace } from "@/lib/workspace/access";

const query = z.object({ workspaceId: z.uuid(), lane: z.enum(["gtm", "seo", "geo", "content"]).default("gtm") });

export async function GET(req: Request): Promise<Response> {
  const parsed = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  const authorization = await authorizeWorkspace(parsed.data.workspaceId, req);
  if (!authorization.ok) return Response.json({ error: "forbidden" }, { status: authorization.status });
  const prompts = await loadSuggestedPrompts(authorization.workspaceId, parsed.data.lane);
  return Response.json({ prompts }, { headers: { "cache-control": "no-store" } });
}
