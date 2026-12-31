import { z } from "zod";

import { runResearch } from "@/lib/onboarding/service";
import { isMissingRelation } from "@/lib/onboarding/store";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

const bodySchema = z.strictObject({ workspaceId: z.uuid() });
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * The founder's explicit "look up my site". The site comes from the saved
 * answer, never from this request, and every provider call is spend-gated.
 */
export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({ error: "invalid_request" }, 400);
  try {
    const authorization = await authorizeWorkspace(parsed.data.workspaceId, req);
    if (!authorization.ok) return reply({ error: "forbidden" }, authorization.status);
    const { status, ...body } = await runResearch(parsed.data.workspaceId);
    return reply(body, status);
  } catch (error) {
    if (isMissingRelation(error)) return reply({ error: "onboarding_unavailable" }, 503);
    console.error("[onboarding] research request failed", error instanceof Error ? error.name : "UnknownError");
    return reply({ error: "request_failed" }, 500);
  }
}
