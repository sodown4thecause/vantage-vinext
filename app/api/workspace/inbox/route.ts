import { decodeCursor, emptyCounts, inboxQuerySchema, type InboxPage } from "@/lib/inbox/items";
import { listInbox } from "@/lib/inbox/store";
import { authorizeWorkspace, memoryBackend } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

function respond(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** Threads from every scan. Decisions are still saved through POST /api/workspace/threads. */
export async function GET(req: Request): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const fields = Object.fromEntries(params);
  const parsed = inboxQuerySchema.safeParse(fields);
  if (params.size !== Object.keys(fields).length || !parsed.success
    || (parsed.data.cursor && !decodeCursor(parsed.data.cursor, parsed.data.sort))) {
    return respond({ error: "invalid_request" }, 400);
  }
  try {
    const authorization = await authorizeWorkspace(parsed.data.workspaceId, req);
    if (!authorization.ok) return respond({ error: "forbidden" }, authorization.status);
    // The in-memory backend runs no saved scans.
    const page: InboxPage = memoryBackend()
      ? { items: [], nextCursor: null, counts: emptyCounts() }
      : await listInbox(authorization.workspaceId, parsed.data);
    return respond(page, 200);
  } catch {
    return respond({ error: "request_failed" }, 500);
  }
}
