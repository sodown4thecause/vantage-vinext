import { z } from "zod";

import { listLatestPicks } from "@/lib/threads/store";
import { authorizeWorkspace, memoryBackend } from "@/lib/workspace/access";

const querySchema = z.strictObject({ workspaceId: z.uuid() });

export const dynamic = "force-dynamic";

function respond(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** The saved queue: threads from the newest scan that picked any. */
export async function GET(req: Request): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const fields = Object.fromEntries(params);
  const parsed = querySchema.safeParse(fields);
  if (params.size !== Object.keys(fields).length || !parsed.success) return respond({ error: "invalid_request" }, 400);
  try {
    const authorization = await authorizeWorkspace(parsed.data.workspaceId, req);
    if (!authorization.ok) return respond({ error: "forbidden" }, authorization.status);
    // The in-memory backend runs no saved scans.
    const threads = memoryBackend() ? [] : await listLatestPicks(authorization.workspaceId);
    return respond({ threads }, 200);
  } catch {
    return respond({ error: "request_failed" }, 500);
  }
}
