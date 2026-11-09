import { z } from "zod";

import { ANALYTICS_EVENTS, approvalDecisionProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { getApprovalsService } from "@/lib/approvals/service";
import { ApprovalServiceError } from "@/lib/approvals/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  workspaceId: z.uuid(),
  decision: z.enum(["approve", "deny"]),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  if (!id || typeof id !== "string") {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, decision } = parsed.data;

  const authorization = await authorizeWorkspace(workspaceId, req);
  if (!authorization.ok) {
    return Response.json({ error: "forbidden" }, { status: authorization.status });
  }

  try {
    const approval = await getApprovalsService().decide(
      workspaceId,
      id,
      decision,
      authorization.userId,
    );

    const { analytics, context } = await requestAnalytics();
    analytics?.capture(
      decision === "approve"
        ? ANALYTICS_EVENTS.approvalGranted
        : ANALYTICS_EVENTS.approvalDenied,
      authorization.userId,
      approvalDecisionProperties({
        workspaceId,
        approvalId: approval.id,
        provider: approval.provider,
        action: approval.action,
        estimateUsd: approval.estimateUsd,
        decision,
      }),
      context,
    );

    return Response.json({ approval });
  } catch (error) {
    if (error instanceof ApprovalServiceError) {
      if (error.code === "not_found") {
        return Response.json({ error: "not found" }, { status: 404 });
      }
      if (error.code === "conflict") {
        return Response.json({ error: "conflict" }, { status: 409 });
      }
      if (error.code === "unavailable") {
        return Response.json({ error: "approvals unavailable" }, { status: 503 });
      }
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}

