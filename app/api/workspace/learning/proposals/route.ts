import { z } from "zod";

import { ANALYTICS_EVENTS, learningEventProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { getLearningEngine } from "@/lib/learning/engine";
import { LearningError, SKILL_DIFF_KINDS } from "@/lib/learning/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

const bodySchema = z.object({
  workspaceId: z.uuid(),
  community: z.string().trim().min(1).max(60),
  kind: z.enum(SKILL_DIFF_KINDS),
  diff: z.string().trim().min(1).max(2000),
  exemplarIds: z.array(z.uuid()).min(1).max(20),
  rationale: z.string().max(500).optional(),
  baseVersionId: z.uuid().nullish(),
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
    return Response.json({
      proposals: await getLearningEngine().listProposals(workspaceId.data),
    });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}

export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, ...input } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const proposal = await getLearningEngine().propose(workspaceId, input);
    const { analytics, context } = await requestAnalytics();
    analytics?.capture(
      ANALYTICS_EVENTS.skillProposed,
      authorization.userId,
      learningEventProperties({
        workspaceId,
        proposalId: proposal.id,
        community: proposal.community,
        kind: proposal.kind,
      }),
      context,
    );
    return Response.json({ proposal }, { status: 201 });
  } catch (error) {
    if (error instanceof LearningError) {
      if (error.code === "not_found") {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      if (error.code === "conflict") {
        return Response.json({ error: "conflict" }, { status: 409 });
      }
      if (error.code === "gate_failed") {
        return Response.json({ error: "gate_failed", reasons: error.reasons }, { status: 409 });
      }
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}