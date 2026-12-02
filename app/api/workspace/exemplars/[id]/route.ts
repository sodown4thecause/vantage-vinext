import { z } from "zod";

import { ANALYTICS_EVENTS, exemplarEventProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { getExemplarStore } from "@/lib/exemplars/store";
import type { ExemplarView } from "@/lib/exemplars/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

const patchSchema = z.object({
  workspaceId: z.uuid(),
  action: z.enum(["exclude", "restore"]),
});

export const dynamic = "force-dynamic";

type ItemContext = { params: Promise<{ id: string }> };

async function captureLifecycle(
  event: string,
  userId: string,
  workspaceId: string,
  exemplar: ExemplarView,
): Promise<void> {
  const { analytics, context } = await requestAnalytics();
  analytics?.capture(
    event,
    userId,
    exemplarEventProperties({
      workspaceId,
      exemplarId: exemplar.id,
      community: exemplar.source.community,
      split: exemplar.split,
      judgment: exemplar.judgment,
    }),
    context,
  );
}

export async function PATCH(req: Request, ctx: ItemContext): Promise<Response> {
  const { id } = await ctx.params;
  const parsedId = z.uuid().safeParse(id);
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsedId.success || !parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, action } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const store = getExemplarStore();
    const exemplar =
      action === "exclude"
        ? await store.exclude(workspaceId, parsedId.data)
        : await store.restore(workspaceId, parsedId.data);
    if (!exemplar) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    await captureLifecycle(
      action === "exclude"
        ? ANALYTICS_EVENTS.exemplarExcluded
        : ANALYTICS_EVENTS.exemplarRestored,
      authorization.userId,
      workspaceId,
      exemplar,
    );
    return Response.json({ exemplar });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}

export async function DELETE(req: Request, ctx: ItemContext): Promise<Response> {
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
    const store = getExemplarStore();
    // Read first so the delete event carries the same aggregate labels.
    const exemplar = await store.get(workspaceId.data, parsedId.data);
    if (!exemplar || !(await store.delete(workspaceId.data, parsedId.data))) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    await captureLifecycle(
      ANALYTICS_EVENTS.exemplarDeleted,
      authorization.userId,
      workspaceId.data,
      exemplar,
    );
    return new Response(null, { status: 204 });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
