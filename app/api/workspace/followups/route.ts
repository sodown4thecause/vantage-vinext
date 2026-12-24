import { z } from "zod";

import {
  FollowUpWatchNotFound,
  checkFollowUpWatchAsync,
  listActiveFollowUpWatchesAsync,
  markFollowUpHandledAsync,
  registerFollowUpWatchAsync,
} from "@/lib/followup/store";
import { followUpReplyInput, registerFollowUpWatchInput } from "@/lib/followup/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

const registerSchema = registerFollowUpWatchInput.safeExtend({ workspaceId: z.uuid() });
const querySchema = z.strictObject({ workspaceId: z.uuid() });
const target = { workspaceId: z.uuid(), id: z.uuid() };
const patchSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...target, action: z.literal("mark_handled") }),
  // Replies come from the caller: this route never fetches a community.
  z.strictObject({ ...target, action: z.literal("check"), replies: z.array(followUpReplyInput).max(500) }),
]);

export const dynamic = "force-dynamic";

function respond(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
const invalidRequest = () => respond({ error: "invalid_request" }, 400);
const forbidden = (status: 401 | 403) => respond({ error: "forbidden" }, status);
const requestFailed = () => respond({ error: "request_failed" }, 500);

export async function GET(req: Request): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const fields = Object.fromEntries(params);
  if (params.size !== Object.keys(fields).length) return invalidRequest();
  const parsed = querySchema.safeParse(fields);
  if (!parsed.success) return invalidRequest();
  try {
    const authorization = await authorizeWorkspace(parsed.data.workspaceId, req);
    if (!authorization.ok) return forbidden(authorization.status);
    const watches = await listActiveFollowUpWatchesAsync(authorization.workspaceId);
    console.info("followup_watches", { operation: "list", count: watches.length });
    return respond({ watches }, 200);
  } catch {
    return requestFailed();
  }
}

export async function POST(req: Request): Promise<Response> {
  const parsed = registerSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return invalidRequest();
  const { workspaceId, ...input } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) return forbidden(authorization.status);
    const { watch, created } = await registerFollowUpWatchAsync(authorization.workspaceId, input);
    console.info("followup_watches", { operation: "register", count: 1 });
    return respond({ watch }, created ? 201 : 200);
  } catch {
    return requestFailed();
  }
}

export async function PATCH(req: Request): Promise<Response> {
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return invalidRequest();
  const patch = parsed.data;
  try {
    const authorization = await authorizeWorkspace(patch.workspaceId, req);
    if (!authorization.ok) return forbidden(authorization.status);
    const workspaceId = authorization.workspaceId;
    if (patch.action === "mark_handled") {
      const watch = await markFollowUpHandledAsync(workspaceId, patch.id);
      console.info("followup_watches", { operation: "mark_handled", count: 1 });
      return respond({ watch }, 200);
    }
    const { watch, check, recorded } = await checkFollowUpWatchAsync(workspaceId, patch.id, patch.replies);
    console.info("followup_watches", { operation: "check", count: check.nudges.length, recorded });
    return respond({ watch, check }, 200);
  } catch (error) {
    if (error instanceof FollowUpWatchNotFound) return respond({ error: "not_found" }, 404);
    return requestFailed();
  }
}
