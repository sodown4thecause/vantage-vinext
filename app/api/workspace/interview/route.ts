import { z } from "zod";

import { getInterviewStore } from "@/lib/interview";
import { authorizeWorkspace } from "@/lib/workspace/access";

const field = z.string().max(8000).optional();
const bodySchema = z
  .object({
    workspaceId: z.uuid(),
    conversationId: z.uuid().optional(),
    answer: z.string().trim().min(1).max(8000).optional(),
    /** Card fields the owner accepted or edited. */
    confirm: z
      .object({
        productDescription: field,
        targetCustomer: field,
        competitors: field,
        communities: field,
        keywords: field,
      })
      .optional(),
    timeZone: z.string().max(64).optional(),
  })
  .refine((body) => (body.answer === undefined) !== (body.confirm === undefined), {
    message: "Send an answer or confirmed fields",
  });

export const dynamic = "force-dynamic";

/**
 * One interview turn, ported from the OpenNext baseline. The store owns
 * conversation state; the route owns the request contract (400/403/404/409)
 * and the workspace-member gate shared with the other workspace routes.
 */
export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, conversationId, answer, confirm, timeZone } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const result = await getInterviewStore().turn({
      workspaceId,
      conversationId,
      answer,
      confirm,
      timeZone,
    });
    return Response.json(result.body, { status: result.ok ? 200 : result.status });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
