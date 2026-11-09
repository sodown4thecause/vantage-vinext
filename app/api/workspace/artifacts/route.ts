import { z } from "zod";

import { getArtifactsService } from "@/lib/workspace";
import { authorizeWorkspace } from "@/lib/workspace/access";
import { MAX_SAVED_ARTIFACTS, SAVED_ARTIFACT_LANES } from "@/lib/workspace/artifacts";
import { blockListSchema } from "@/lib/workspace/blocks";

const bodySchema = z.object({
  workspaceId: z.uuid(),
  lane: z.enum(SAVED_ARTIFACT_LANES),
  title: z.string().trim().min(1).max(200),
  blocks: blockListSchema,
});

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const workspaceId = z
    .uuid()
    .safeParse(new URL(req.url).searchParams.get("workspaceId"));
  if (!workspaceId.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  try {
    const authorization = await authorizeWorkspace(workspaceId.data, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    return Response.json({ artifacts: await getArtifactsService().list(workspaceId.data) });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}

export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, lane, title, blocks } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const service = getArtifactsService();
    if ((await service.count(workspaceId)) >= MAX_SAVED_ARTIFACTS) {
      return Response.json(
        {
          error: "limit_reached",
          message: `You can keep up to ${MAX_SAVED_ARTIFACTS} saved items. Delete some to save more.`,
        },
        { status: 409 },
      );
    }
    const artifact = await service.create(workspaceId, { lane, title, blocks });
    return Response.json({ artifact }, { status: 201 });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
